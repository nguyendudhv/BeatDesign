# Server-side generation queue

## Outcome

"Generate all" and chain runs keep going after the browser is closed. The local
BeatDesign server sends the next node when a job ends, keeps at most 20 running,
and writes results to the Canvas.

## Constraints

- Local single-user server only. No remote deployment, accounts or cloud queue.
- A paid job is never sent twice: a submit of unknown outcome is not repeated.
- Single-node generation in the browser stays as it is.
- The Command Kernel remains the only write path for the Canvas.

## Design

- `generation_queue` table holds the nodes that are not accepted yet.
- The scheduler is the existing `createGenerationQueue`, run in the server.
- One service submits a Canvas node; MCP and the queue both use it.
- Queue-owned output cards carry a `queue-` run id. The browser does not follow
  them; the server is their only writer.
- The worker starts with the first request after a server start.
- A project may hold two upload authorizations, so the worker sends at most two
  nodes side by side. Finding both taken counts as "no capacity": the node waits.

## Rules found in review

- A send that did not finish is settled from the generation history: no job row
  means the provider was not called (repeat after five minutes); a row means
  never repeat.
- Canvas writes made from a read are not replayed after a revision conflict;
  they read again.
- The server writes a job followed by a page only after the page has left it.
- A reloaded module stops the worker of the old one.

## Acceptance

- Enqueued nodes are sent in dependency order, at most 20 running.
- A new worker (server restart) continues from the table without resending.
- A refusal for capacity leaves no failed card and is retried.
- The browser shows waiting nodes and can remove one or stop a group.
- `pnpm typecheck`, `pnpm test`, `pnpm i18n:check`, `pnpm build` pass.
