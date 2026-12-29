# Genway model catalog and its consumers: implementation report

Status: done, with the concerns below. Nothing was committed or staged.

Canvas, Studio, Editor and MCP now offer the 24 Genway models with only the
options Genway accepts. Video analysis is no longer offered, and old projects
that contain it still load.

## Checks

| Check | Result |
|-------|--------|
| `pnpm typecheck` | pass, whole tree |
| `pnpm test` | 634 of 634, whole tree |
| `pnpm i18n:check` | pass |
| Catalog against `docs/api-genway-reference.md` | all 24 models match: aspects, resolutions, durations, quality, sound, defaults and reference counts (one-off script, not kept) |
| `pnpm build`, browser check, MCP-to-UI check, real Genway call | not run |

## What changed

- **Catalog.** `effect-registry.ts` holds the 24 models. The Genway key works as
  an alias in the UI, the request contract and MCP. Reference limits and slots
  come from `GENWAY_MODELS`; `beatapi-model-contract.ts` is deleted.
- **Combination rules.** Kling 2.6 allows sound only at 1080p, and two frames
  force 1080p without sound. Grok video allows 1080p only for text or a lone
  first frame. The pickers hide the other values, and a saved draft with a value
  its model no longer accepts is corrected when it is opened.
- **Sound toggle.** New in Canvas and Studio, shown only for the 7 models with a
  real choice. It is saved with cards, templates, history and MCP operations.
- **Removed models.** `retired-models.ts` keeps the names of 16 models. Their
  cards stay readable and refuse to generate; they never switch model.
- **Video analysis.** Removed from the pickers and Studio. Old cards and reports
  stay readable. MCP refuses a request before it touches Canvas.
- **Editor AI redo.** Uses Muse Video with the clip as `@Video1`, at the
  supported aspect ratio nearest to the clip.
- **Tail-frame continuation.** Uses Seedance 2 when the source model is gone or
  cannot start from a frame.

## Bugs fixed along the way

After a failed resume, a Canvas card stayed busy for good, with its pickers
disabled. Every unfinished BeatAPI job would have hit this. The new test failed
before the fix and passes after it.

A paid Genway job whose file is over the local limit (50 MB picture, 100 MB clip)
stayed `processing`, and every poll downloaded it again. `generation-sync.ts` now
ends it as failed after one download, with a message that includes the file
address. A download that fails for another reason is still retried.

## Fixed after the code review

Each fix has tests that failed before the change.

- **A long render was marked failed.** Canvas and AI redo stopped after 120
  checks, about ten minutes. Both now use `src/core/effects/wait-for-generation.ts`,
  which has no time limit and keeps trying while the local server is down. Only
  Genway's own final answer, or a 4xx from the local status route (except 408 and
  429), ends a job as failed. Leaving Canvas stops the checks and leaves both
  cards `processing`; opening it again resumes them.
- **Running jobs were forgotten after a restart.** `resumeUnfinishedGenerations`
  in `src/core/effects/server-poller.ts` starts polling again for every
  unfinished row with a Genway job id, in all projects. It only reads job states.
  Rows without a job id and rows of a removed provider are skipped. It runs once
  in the background of the first request after a server start (`src/server.ts`),
  and again whenever a generation list is loaded, which also covers jobs left by
  an MCP process that has exited. A one-off script ran the real server entry
  against a temporary database and a fake Genway: three requests were answered
  first, then one `GET /v1/jobs/{id}` followed. The
  unused `runDueGenerationStatusPasses` and `runGenerationStatusPass` are gone.
- **An MCP card with default settings was refused by most models.** Settings the
  caller leaves out now come from the chosen model, and the tool schema no longer
  announces fixed defaults for them. A test submits such a card for all 24 models
  against a fake Genway. A value the caller sets is never replaced.
- **A refused MCP submit left a failed output card.** The full precheck now runs
  before anything is placed, so a refusal changes nothing on Canvas.
- **Refused frame wording was shown in English.** The adapter's six frame messages
  are translated. New Canvas generations did not translate any model error
  before; they do now.
- **"@Image1 as first frame" was not recognized without "the".** The workspace now
  accepts the same wording as the adapter, so Grok video offers 1080p for it.

## Fixed after the user's first real run

**What happened.** A Muse Image job succeeded and its picture was saved, but the
Canvas card said failed with "waitForGenerationResult is not defined". The cause
was mine: I saved `generation-controller.ts` with the new call before its import,
and the running dev server reloaded that half-finished file. Later changes were
built and tested in a private copy, then moved over file by file, imports first.

- **Recovery.** When Canvas loads, a failed output card with a generation id asks
  the local server once. A finished job puts its result on the card, a running one
  is followed again, and anything else leaves the card and its error alone.
  Nothing is submitted. An older attempt that comes back is added as a take and
  does not replace a newer selection.
- **Visible failures.** The newest attempt decides the state of the card. A failed
  one shows its reason, and an address in it can be opened. An earlier result
  stays visible, and failed attempts still do not count as takes.
- **Progress.** The card shows a centred spinner from the click on, and the
  percentage once Genway reports one. It lives in
  `src/components/beatcanvas/generation-activity-store.ts`, never in the Canvas
  document. Resumed jobs show it too.
- **Studio feed.** Running items show the same percentage for as long as the job
  runs. Failed items stay in the feed with their error.
- **Double click.** A second click on Generate while the draft was still being
  saved could submit it twice. It is now ignored.

The card and feed states were checked in a static render with the project's CSS,
not in the running app.

## Capabilities lost compared with BeatAPI

- Video analysis.
- 16 models: Nano Banana, Nano Banana 2.1, GPT Image 2, GPT Image 2.5 (2),
  Qwen Image 2.1, Veo 3.1, MiniMax H3 (5), Wan 3.0 (2), HappyHorse (2).
- Video and audio references on Seedance, and the `adaptive` aspect ratio.
- AI redo of selections under 4 seconds. The upper limit rises from 15 to 30.
- Results of BeatAPI jobs that had not finished. They show as failed with a
  reason; the stored history row is not changed.

## Known limits

- Studio does not list the two motion control models, because it cannot attach a
  video. Canvas does.
- Muse Image and Muse Video have no icon in `public/model-icons`. Canvas shows a
  generic icon and Studio shows the app logo. I did not invent a trademark.
- One request takes at most 20 references, so Muse Video's combined 30 is out of
  reach. Canvas has never been able to attach audio, so its 5 sounds are too.
- Two error messages are English only: the one for a removed provider's job, and
  the one for a file too large to save.
- `core/editor/beatapi-redo.ts` keeps its file name.
- Genway always sends a progress number, and it stays 0 for models that do not
  report any. Such a card reads "0%" until the result arrives.
- The percentage changes at most every 20 seconds, because the server asks Genway
  that often. Genway's documentation recommends 5 to 10 seconds.
- Studio now also lists failed jobs from before this change, among its last 80.
- Closing the editor during an AI redo saves the finished video to the project's
  assets, but does not add it to the clip as a Take.
- An MCP submit that fails after the precheck, for example because an upload fails
  or Genway refuses the job, still leaves a failed output card with the reason.

## Unresolved questions

- Should Studio offer motion control? It would need a video upload there.
- Is there an official Muse icon we may use?
- Should the server ask Genway every 5 to 10 seconds instead of every 20?
