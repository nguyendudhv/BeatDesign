import { AsyncLocalStorage } from 'node:async_hooks';
import type { createClient } from '@libsql/client';

/**
 * libsql runs a statement synchronously. A write that meets the write lock of a
 * transaction of this process waits inside that call, so the transaction cannot
 * go on: the whole server stands still until the busy timeout, and the write
 * fails with SQLITE_BUSY. Writes wait here instead, without blocking.
 */

/** Longer than any transaction should take; after it the write tries anyway. */
const MAX_WAIT_MS = 10_000;

// Shared through the global object: after a reload in development, work begun
// by the earlier copy of this module is still writing.
const turn = ((
  globalThis as typeof globalThis & {
    __beatdesignWriteTurn?: {
      inside: AsyncLocalStorage<true>;
      open: Promise<void> | null;
    };
  }
).__beatdesignWriteTurn ??= {
  inside: new AsyncLocalStorage<true>(),
  open: null,
});

/** Runs a write transaction. The caller lets only one run at a time. */
export async function holdWriteTurn<T>(run: () => Promise<T>): Promise<T> {
  let release!: () => void;
  turn.open = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    return await turn.inside.run(true, run);
  } finally {
    turn.open = null;
    release();
  }
}

const waitAtMost = (open: Promise<void>, ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void open.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });

/** Reads go on during a write transaction, which WAL allows. */
const isRead = (statement: unknown) =>
  /^\s*(select|pragma|explain)\b/i.test(
    typeof statement === 'string'
      ? statement
      : (statement as { sql: string }).sql
  );

type Client = ReturnType<typeof createClient>;

/** Makes the writes of a client wait for the open transaction. */
export function waitForTransactions(client: Client): Client {
  const wait = async () => {
    const deadline = Date.now() + MAX_WAIT_MS;
    while (turn.open && Date.now() < deadline) {
      await waitAtMost(turn.open, deadline - Date.now());
    }
  };
  // Without a transaction to wait for, the statement runs at once, so nothing
  // can begin between the check and the write.
  const mustWait = () => turn.open !== null && !turn.inside.getStore();

  const execute = client.execute.bind(client) as (
    ...args: unknown[]
  ) => ReturnType<Client['execute']>;
  client.execute = (async (...args: unknown[]) => {
    if (mustWait() && !isRead(args[0])) await wait();
    return execute(...args);
  }) as Client['execute'];

  const batch = client.batch.bind(client);
  client.batch = async (...args) => {
    if (mustWait()) await wait();
    return batch(...args);
  };

  return client;
}
