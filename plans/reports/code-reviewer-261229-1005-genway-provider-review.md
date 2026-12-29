# Code Review Summary: Genway provider

## Scope

- Uncommitted changes on `feat/genway-provider`: 133 tracked files (+3072 / -5367) plus 3557 lines in new files under `src/`.
- Focus: money paths (submit, retry, poll, save), the exact `POST /v1/jobs` body per model family, security of the new media check, regressions.
- Method: read the code against `docs/api-genway-reference.md`, compared with `HEAD`, and ran four throwaway scripts outside the repo with the network stubbed and a scratch database. Findings marked "Reproduced" come from those runs. Everything else is from reading.
- No source file was changed. Genway was not called. `data/` was not read.

## Overall Assessment

The request bodies match the API reference for all 24 models, and the code never sends a second charge by itself: one key and one body are repeated for each generation. The weak side is what happens around that. A paid job can be dropped by a restart, a slow render or an unconfirmed submit, and the user is then invited to pay again. On frames-only models a one-sided frame request is sent reversed.

"New" means this change introduced it. "Pre-existing" means `HEAD` behaves the same, and it still costs credits with Genway.

## Critical Issues

None. I found no path where the app itself charges twice, and no API key exposure.

## High Priority

### H1. An unconfirmed submit is given up, although Genway can still answer it

`src/core/adapters/genway-adapter.ts:493-497`, `src/core/effects/submit-generation.ts:379-388`, `src/core/effects/generation-sync.ts:55-57`. The developers list both cases as known limits.

- **Retries run out.** Six attempts get no answer, but Genway did create the job. The generation is saved as `failed` with a warning. The next Generate click uses a new generation ID, so a new idempotency key, and is charged again. The first result is never fetched.
- **The app stops before the job ID is saved.** The row stays `pending` without a task ID. `generation-sync` returns early for such rows, so nothing ever asks Genway. Reproduced: status stays `pending`, 0 Genway calls.
- **The window is long.** Six 60 s timeouts plus 33 s of waits is about 6.5 minutes, plus uploads. If the page reloads in that window, the Canvas output card has no `sourceGenerationId` yet (`src/core/beatcanvas/generation-controller.ts:697-703`), so it cannot resume.
- **MCP is then blocked.** If the MCP process dies in that window, the card stays `pending` and `src/mcp/generation-canvas.ts:171-185` refuses every later submit from that node.

Fix: before the POST, save the final body and mark the row as unconfirmed. Let the poller repeat the same key and body, which Genway answers with the first job for 24 hours (reference lines 122 and 349). After that, match against `GET /v1/jobs`.

### H2. Running Studio and AI redo jobs are never picked up after a server restart

`src/core/effects/server-poller.ts:25` and `:43`, `src/routes/api/app/projects/$projectId/generations.ts`. Pre-existing.

Pollers live in memory. They restart only when something calls `/api/effects/status`. Canvas does that for saved cards. Studio's history list only reads the database, and AI redo keeps no saved state. `runDueGenerationStatusPasses`, which looks written for this, has no caller.

Scenario: the user starts a 3-minute video in Studio, closes the terminal, and reopens the app later. The item shows "processing" forever and refreshes every 2.5 s. The paid file is not downloaded, and after Genway's retention period it is gone. Reproduced with a saved job ID and no poller: after 25 s of history refreshes the row is still `processing` with 0 Genway calls, and one status sync then makes the call.

Fix: start pollers for all unfinished rows at server start, or when a project's generations are listed. If you reuse `runDueGenerationStatusPasses`, first add a try/catch per row and skip removed providers. It takes the 25 oldest rows, so old BeatAPI rows that stay `pending` could block new jobs.

### H3. Canvas and AI redo mark a paid, still running job as failed after about 10 minutes

`src/core/beatcanvas/generation-controller.ts:391-392, 466, 784-788`; `src/core/editor/beatapi-redo.ts:118-134`. Pre-existing.

Genway states "A render has no time limit" (reference line 102). After 120 polls the Canvas card becomes `failed` with "The task timed out. Please try again." Resume only looks at `pending` and `processing` cards (`use-beatcanvas-generation-runtime.ts:240-246`), so the finished clip never reaches the card. The message asks the user to pay again. Seven failed status calls in a row, about 30 s of the local server being down, have the same effect.

AI redo is stricter: one failed status response ends it (`beatapi-redo.ts:124`), and the take is not added to the clip. In both cases the file still reaches Assets if the server keeps running.

Fix: treat a polling timeout or lost connection as "still running". Keep the card `processing` with its generation ID, and use Studio's existing "still processing" message.

### H4. Frames-only models send a one-sided frame request reversed

`src/core/adapters/genway-adapter.ts:125-131, 182-186`. New. `HEAD` refused Kling 3 images without a full frame assignment.

Affects Veo 3.1 Lite and Kling 4.0, 3.0 and 2.6. If the prompt directives do not cover every image, the code falls back to attachment order without telling the user. Reproduced:

| Prompt and images | Sent to Genway |
| --- | --- |
| Kling 4.0, 2 images, "@Image2 as the first frame" | Image 1 = first, Image 2 = **last** |
| Veo, 2 images, "@Image1 as the last frame" | Image 1 = **first**, Image 2 = last |
| Kling 4.0, 1 image, "@Image1 as the last frame" | Image 1 = **first** |

The user pays for a clip that runs the wrong way. `docs/PROVIDERS.md:55` documents the order rule, but not that it overrides a directive.

Fix: use attachment order only when the prompt has no frame directive. With one directive and two images, assign the other image to the free frame. Refuse a last frame without a first.

## Medium Priority

### M1. "Nothing was charged" can be shown when a charge is possible

`src/core/adapters/genway-adapter.ts:491-492`. New.

A final refusal is thrown before the earlier unanswered attempt is considered. Reproduced: attempt 1 loses its connection, attempt 2 gets `503 maintenance`, and the user sees "Nothing was charged." The same happens with 429 `too_many_in_flight` and 401, which show a plain error without the warning.

Fix: check `jobMayExist` first, and show the "may have been charged" message whenever an earlier attempt was unanswered.

### M2. A first-frame request becomes a plain reference on mixed models

`src/core/adapters/genway-adapter.ts:125-131, 206-211`. The fallback is documented, and `HEAD` had a similar one.

Affects Seedance, Grok Video and Muse Video. Reproduced: Seedance 2 with two images and "@Image1 as the first frame" sends both as `reference`. Per reference line 110, only models with a `reference_video` or `audio` role read `@ImageN`. Seedance and Grok have neither, so the frame request is lost and still charged.

Fix: refuse a partial frame directive with a clear message before upload.

### M3. The chosen aspect ratio is dropped when a first frame is attached

`src/core/adapters/genway-adapter.ts:229-235`; pickers at `src/components/studio/studio-composer.tsx:80` and `src/components/beatcanvas/beatcanvas-front-layer.tsx:417`. New.

Genway ignores `aspect` next to a first frame, so leaving it out is right. Both pickers still offer it, and history records the chosen value. Scenario: the user picks 9:16, attaches a 16:9 picture on Kling 4.0, and pays for a 16:9 clip. Reproduced: the body has no `aspect`.

Fix: disable the picker or show "follows the first frame" when a first frame will be sent. Add the same note to the MCP result.

### M4. A result that cannot be saved is downloaded again every 20 s, without an error

`src/core/effects/generation-sync.ts:91-93`, `src/core/effects/server-poller.ts:59-62`, `src/core/effects/output-storage.ts:160-162`. Pre-existing. This change already ends the job for oversized files, but not for the other causes.

With a full disk, or a media link that answers 403 or 404, the job shows "processing" while up to 100 MB is fetched every 20 s. The reason appears only in the server console.

Fix: back off after a few failures, and store the error and the file address on the generation so the user can fetch it.

### M5. A rejected or changed API key is not reported on running jobs

`src/core/adapters/genway-adapter.ts:553-568`. New.

- With an invalid or removed key, jobs stay "processing" with no reason shown.
- After switching to another Genway account, Genway answers `job_not_found` and the paid job is marked failed for good. Switching back does not recover it. The developers documented this second case.

Fix: show the key problem in the status response. Record which key a job used, for example by its masked preview, and treat `job_not_found` under a different key as "cannot check".

## Low Priority

- **MCP cards with default settings are refused after the output card is placed.** `src/mcp/server.ts:1015-1026`, defaults in `src/core/commands/schema.ts:106-112`. Reproduced: 18 of 24 models refuse an untouched card, for example `Unsupported wmOutputQuality for model kling-v4: 1k`. Nothing is charged, but a failed card is left behind. Fill in model defaults and run the precheck first.
- **Studio ignores a failed settings lookup.** `src/components/studio/beat-studio-workspace.tsx:152-159`. If `/api/effects/metadata` returns an error, no settings are sent and Genway's defaults are charged. Unlikely for a local route. Pre-existing. Throw when the schema is missing.
- **Per-model file limits are found only after upload.** `src/core/adapters/genway-adapter.ts:316-340`. Examples: 10 MB for Kling and Grok, 20 MB for Veo. Free, documented in `docs/PROVIDERS.md`.
- **A finished job with one unusual file address fails without giving the address.** `src/core/adapters/genway-adapter.ts:402-408`. Save the good files, or include the address as the oversize error does.
- **Sound off on an always-sound model is dropped without notice.** `src/core/adapters/genway-adapter.ts:240`. The UI cannot reach this; an MCP-made card can.
- **The same picture as first and last frame becomes one first frame.** `src/core/commands/generation-compiler.ts:97`. Pre-existing.
- **AI redo near 4 s or 30 s.** `src/core/editor/beatapi-redo.ts:27-29`. An encoded clip slightly outside the range is refused by Genway, free of charge.
- **Unrelated file.** `docs/Tai-lieu-API-Codely-PixVerse.md` describes another provider. Leave it out of the commit.

## Security

No blocking finding.

- The key is sent only in the `Authorization` header, redirects are refused on API calls, errors are rewritten, and the config route returns a masked preview.
- The media check blocks literal private IPv4 and IPv6 addresses, other ports, credentials in the URL, and private redirect targets.
- Host names that resolve to a private address still pass, which the developers documented with a reason. I found no route or MCP tool that lets a caller store an arbitrary media address, and the download route serves only addresses recorded from Genway. I would not block on it.
- Trusted-local-request checks on the changed routes are unchanged. `/api/storage/upload` still relies on custom headers and the upload intent, as before.

## Regressions beyond analysis and removed models

- H4: Kling 3 no longer refuses an incomplete frame assignment.
- Old BeatAPI results that were never saved locally can no longer be downloaded through `/api/assets/download` (403).
- `src/` and `scripts/` contain no BeatAPI API calls. The remaining `beatapi.io` addresses are project website and support links.

## Recommended Actions

1. Fix H4 and M1. Both are small and local to the adapter.
2. Fix H3 by keeping the card running on a polling timeout.
3. Fix H2 by restarting pollers for unfinished rows.
4. Fix H1. It needs a saved body and an "unconfirmed" state, and can build on H2.
5. Then M2 to M5.

Tests worth adding: a partial frame directive for each model family, an unanswered attempt followed by a refusal, a running row after a restart, and a Canvas poll that runs out.

## Metrics

- Type coverage, test coverage and lint count: not measured.
- Typecheck, 573 tests, i18n and build were reported as passing. I did not rerun them.
- Not checked: the browser UI, and any real Genway response.

## Unresolved Questions

1. For a partial frame directive, should the app fill in the other frame or refuse? I suggest filling in for two images on frames-only models and refusing everywhere else.
2. Is H1 acceptable as a documented limit for the first release? The user then has to check console.genway.io by hand.
