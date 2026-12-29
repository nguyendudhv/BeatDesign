import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a write made during a transaction waits for it without stalling the server', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'beatdesign-write-turn-'));
  process.env.BEATDESIGN_DATA_DIR = directory;
  const {db} = await import('./index');
  const {withDatabaseTransaction} = await import('./transaction-context');
  const {closeSqliteDb} = await import('./sqlite');
  const root = await db();
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    await root.$client.execute('CREATE TABLE turn_probe (id TEXT)');
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const transaction = withDatabaseTransaction(async (tx) => {
      await (tx as any).$client.execute("INSERT INTO turn_probe VALUES ('first')");
      await held;
      await (tx as any).$client.execute("INSERT INTO turn_probe VALUES ('second')");
    });
    await pause(50);

    const startedAt = Date.now();
    let isWritten = false;
    const write = root.$client
      .execute({sql: 'INSERT INTO turn_probe VALUES (?)', args: ['other']})
      .then(() => { isWritten = true; });
    // Timers still run while the write waits, and reads are not held back.
    await pause(20);
    assert.ok(Date.now() - startedAt < 1_000);
    assert.equal(isWritten, false);
    assert.equal((await root.$client.execute('SELECT * FROM turn_probe')).rows.length, 0);

    release();
    await transaction;
    await write;
    assert.deepEqual(
      (await root.$client.execute('SELECT id FROM turn_probe')).rows.map((r:any)=>r.id),
      ['first', 'second', 'other']
    );
  } finally {
    await closeSqliteDb();
    await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  }
});
