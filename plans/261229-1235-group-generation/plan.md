# Generate a whole Canvas group

Status: implemented. Automated checks pass; the final code has not been checked in a browser with a group of six or more nodes. Branch: `feat/genway-provider`.

## Outcome

An organization group on Canvas has a "Generate all" button next to Tidy up / Row / Column / Fit contents. It submits every image and video generation node of the group, and skips nodes that already succeeded or are running.

## Constraints

- Reuse the single-node path (`runGenerateDraft` -> `runDraftGeneration`): same precheck, intent token, take history and error text. No second submit path, no new API route.
- `/api/effects/precheck` allows one request per 500 ms per project.
- At most 7 active generation intents per project, and 2 that carry reference uploads (`generation-upload-intent.ts`).
- The click costs money, so a confirm dialog states how many nodes will be submitted and how many are skipped.
- New user-facing strings go to `messages/en.json`, `messages/zh.json` and `messages/ja.json` (`pnpm i18n:check` requires all three).

## Non-goals

No MCP change, no database change, no batch button for multi-selection or legacy workflow groups, no cancel of submitted jobs, no new queue on the server.

## Rules

Members considered: `kind: 'generation'`, type `image` or `video`, not analysis. Other members are ignored.

Skip reasons, checked in this order:

| reason | when |
|---|---|
| `running` | card status pending/processing, one of its outputs is pending/processing, or `isRunning(id)` |
| `succeeded` | card has `url` or `resultText`, or one of its outputs is `succeeded` |
| `unconfirmed` | the newest failed attempt says Genway did not confirm the submit |
| `queued` | `isQueued(id)` (already waiting in another group run) |
| `blocked` | `isBlocked(id)`, or the prompt is empty after text references are resolved |
| `missing_reference` | references a generation card without `url` that this run will not submit (also covers cycles) |

A failed node is not skipped, so clicking again retries it. One exception (reason `unconfirmed`): when Genway did not confirm the last submit, the job may exist and be charged, so the group run leaves it for the user to check and generate alone.

After confirm, a queued node whose configuration or references changed is not submitted. Leaving Canvas must neither submit a node that has not been sent yet nor lose the task id of one that has.

A reference to a generation card without `url` that is in the same run makes the node wait for that node to finish. If the prerequisite fails, the dependent node is not submitted.

## Contract

`src/core/beatcanvas/group-generation.ts` (pure, no React):

```ts
export type GroupGenerationSkipReason =
  | 'running' | 'succeeded' | 'queued' | 'blocked' | 'missing_reference';

export type GroupGenerationPlan = {
  /** Prerequisites come before the nodes that use them; otherwise member order. */
  runnable: Array<{ cardId: string; waitsFor: string[] }>;
  skipped: Array<{ cardId: string; reason: GroupGenerationSkipReason }>;
};

export function planGroupGeneration(params: {
  cards: Record<string, CanvasCard | undefined>;
  memberCardIds: readonly string[];
  isRunning?: (cardId: string) => boolean;
  isQueued?: (cardId: string) => boolean;
  isBlocked?: (cardId: string) => boolean;
}): GroupGenerationPlan;

/**
 * One submit at a time, shared by every group run of one Canvas, with at least
 * `minIntervalMs` (default 600) between starts.
 */
export function createSubmitGate(options?: {
  minIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): { acquire: () => Promise<() => void> };

export function runGroupGeneration(params: {
  runnable: GroupGenerationPlan['runnable'];
  gate: ReturnType<typeof createSubmitGate>;
  /** Re-checked right before each submit; false drops the node. */
  canStart: (cardId: string) => boolean;
  run: (cardId: string, hooks: { onSubmitted: () => void }) =>
    Promise<'succeeded' | 'failed' | 'dropped'>;
  shouldStop?: () => boolean;
  /** Called when a node leaves the queue: it was submitted or dropped. */
  onDequeued?: (cardId: string) => void;
}): Promise<{ succeeded: string[]; failed: string[]; dropped: string[] }>;
```

The gate is held until `onSubmitted` fires or `run` settles, not until the job finishes. A node waiting for a prerequisite must not hold the gate. `run` rejecting counts as failed and must not stop the other nodes.

Controller and runtime:

- `runDraftGeneration` gets `onSubmitted?: () => void`, called once after the provider accepted the submit and the task id is on the output card, before polling.
- `runGenerateDraft(draftId, options)` forwards `options.onSubmitted`. Group runs pass `suppressSuccessToast` and `suppressResultFocus`.

UI:

- `BeatCanvasReactFlowEditor` gets `groupGeneration?: { queuedCardIds: ReadonlySet<string>; onGenerateGroup: (groupId: string) => void }`.
- The button shows only on an expanded group with at least one image/video generation member, and is disabled while a member is queued.
- Click: build the plan. Nothing runnable -> toast with the skip counts. Otherwise confirm dialog (`components/ui/dialog.tsx`). On confirm, plan again and submit only ids that were confirmed and are still runnable.
- One summary toast after the run. Node errors keep their existing per-node toast.
- Leaving Canvas stops nodes that are not submitted yet. Submitted jobs resume as they do today.

## Ownership

| teammate | files |
|---|---|
| core-dev | `src/core/beatcanvas/group-generation.ts` + test, `src/core/beatcanvas/generation-controller.ts`, `src/components/beatcanvas/use-beatcanvas-generation-runtime.ts`, their existing tests |
| ui-dev | `react-flow/react-flow-editor.tsx`, `beatcanvas-shell.tsx`, new `use-group-generation.ts`, new `group-generation-dialog.tsx` (all under `src/components/beatcanvas/`), `messages/en.json`, `messages/zh.json`, `messages/ja.json`, UI tests |

## Acceptance

1. Button visible on the group; dialog counts match the rules above.
2. Succeeded and running nodes are never submitted; a double click cannot submit a node twice.
3. A group of 6+ nodes submits without 429 or intent quota errors.
4. Dependent nodes wait for their prerequisite.
5. `pnpm typecheck`, `pnpm test`, `pnpm i18n:check`, `pnpm build` pass.
6. No real Genway generation is submitted during verification without the user's permission.
