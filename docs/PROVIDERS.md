# Provider configuration

Genway is the built-in and default provider for image and video generation. The adapter keeps its upstream URL fixed to `https://api.genway.io`; users only provide their own Genway API key.

**Not verified live.** This integration is written from the Genway API reference. No paid Genway call has been recorded for any model, reference upload or AI redo. A catalog entry is a supported local integration, not proof of a successful generation.

## Connection

Get a key at [console.genway.io/api](https://console.genway.io/api) and save it in the Connections dialog in the workspace header. Saving tests the key with `GET /v1/me`, which spends nothing. The key is encrypted in the local `config` table with a per-install key stored under `data/`, and it never reaches browser code after it is saved.

A Genway account has one key. Regenerating it on the Genway console replaces the old one at once, so the new key must be saved here too. A BeatAPI key saved by an earlier version stays in the local database but is not used.

## Endpoints

| Purpose | Request |
| --- | --- |
| Test the key | `GET /v1/me` |
| Create a generation | `POST /v1/jobs` with an `Idempotency-Key` header |
| Read a generation | `GET /v1/jobs/{id}` |
| Cancel a running generation | `POST /v1/jobs/{id}/cancel` |
| Upload a picture | `POST /v1/uploads` |
| Upload a clip or sound | `POST /v1/uploads/video/init`, then `PUT /v1/uploads/video/{id}/parts/{n}`, then `POST /v1/uploads/video/{id}/complete`; a failed session is dropped with `DELETE /v1/uploads/video/{id}` |

BeatDesign does not show a price quote or balance, and it does not delete Genway jobs. A job is cancelled only when the user asks for it on a Canvas node.

## Generation lifecycle

UI precheck and submission accept the asset-first generation contract. Studio, Canvas, Editor redo and MCP share the server-side preflight and submission service. Preflight validates project ownership, readable references, model parameters and provider configuration without uploading files. Only the confirmed submission that follows uploads references and creates the job.

- Genway charges a job when it is submitted. It refunds a failed job and keeps the charge of a cancelled one.
- The `Idempotency-Key` is the local generation ID. BeatDesign repeats an uncertain submission with the same key and body, so Genway answers with the first job instead of charging again. If Genway never confirms it, or refuses a repeat after an attempt that got no clear answer, the error says that the job may exist and asks the user to check the Genway console before generating again.
- Polling runs server-side, and browser status requests read local task state. A network error, throttling, a server error or a rejected key leaves the job in progress. Only Genway's own answer about the job ends it, and Canvas and AI redo wait without a time limit. The Studio composer stops waiting after about five minutes and says the job is still running, while the feed keeps refreshing.
- Canvas cards and the Studio feed show the percentage Genway reports, never an estimate. A model that reports nothing stays at 0% until its result arrives.
- After a server restart, the first request to the workspace starts polling again for every unfinished job that Genway had already confirmed, in all Projects. Opening Studio or calling `bdesign_generation_history` does the same, which also picks up jobs left by an MCP process that has exited.
- A failed generation stays visible with its error: on its Canvas card, next to any earlier result, and in the Studio feed. When Canvas loads, it checks each failed card's job once. If the job is still running or has a saved result after all, the card picks it up again. Nothing is resubmitted.
- A running Canvas node has **Cancel job**. It asks first, because Genway keeps the charge of a cancelled job. A job that finished before the cancel keeps its result, and a refused cancel leaves the job running. A submission that never got a Genway job ID is given up only after ten minutes, when no answer can still arrive; its error then says that the job may exist. A node that has run has **Run again**, which asks first and creates a new job.
- A card that is still running but lost its job ID, for example because Canvas closed before it was saved, is linked again when Canvas loads. The server records every job with its Canvas node before calling Genway, so nothing is resubmitted. If no job is recorded, the card keeps spinning until the user cancels it.
- Finished outputs are saved into project-local storage before they are treated as durable Assets. A download that fails is tried again on the next check. Pictures up to 50 MB and clips up to 100 MB can be saved; a larger result ends the generation as failed, with a message that gives the file's address so the user can download it before Genway deletes it.

Genway owns account-level limits, balance and billing. The server adds no generation limit of its own: it submits each confirmed request and surfaces Genway's error when the account has no capacity or credits left.

BeatDesign paces what it sends itself, because a group can hold far more nodes than the account can run at once.

- **Generate all**, and a chain of nodes asked for from its last node, go to the server queue. It is stored in SQLite and sent by the local BeatDesign server, so closing or reloading the browser does not stop it. The computer and the server have to keep running. After a server restart the queue goes on from the first request to the workspace.
- A single node with nothing to send before it is sent by the open Canvas.

- At most 20 image and video jobs run at a time (`MAX_PARALLEL_GENERATIONS` in `src/core/beatcanvas/generation-queue.ts`). The server counts every running job in its database; a Canvas counts the jobs it shows as running. The next node is sent as soon as one ends.
- A node whose referenced nodes are waiting or running is queued and sent when their results arrive. The nodes that others wait for go first, then videos before pictures.
- When Genway answers that its own limit is reached (`too_many_in_flight`, `too_many_jobs`), the node goes back in line and is tried again after a running job ends, or after 15, 30, then 60 seconds. This also covers jobs a queue does not count, and jobs started outside this workspace. The refused attempt stays in the generation history as failed.
- A waiting node can be taken out before it is sent (**Remove from queue**, or **Stop queue** on its group). It is also not sent if the user edits it, or if a node it uses ends without a result; a node from the server queue then says so on its card.
- The server queue marks a node before sending it. If the server stops in between, it looks for the job in the generation history, which records every job before Genway is called. With no record the node was not sent, and is sent after five minutes. With a record it is never sent again: the job is linked to its card, or the card says that the job may exist.
- A job sent by an open Canvas is written to it by that Canvas. When a queued node waits for one and no page has asked about it for 90 seconds, the server writes it.
- Single nodes held back by the limit wait in the browser tab. Leaving Canvas, reloading or closing the tab discards them, after a warning; jobs already sent continue and are recovered as usual.

## Models

The catalog has 24 models. BeatDesign model IDs are stable and stay separate from the model keys sent to Genway; a Genway key is accepted as an alias.

- **Image (11):** Muse Image; Nano Banana Pro, 2 and 2 Lite; Grok Imagine Image 2.0; Seedream 4.5, 5.0 Lite, 5.0 Pro and 5.5; GPT Image 2.6 Sunburst and 2.6 Flare.
- **Video (13):** Muse Video; Veo 3.1 Lite; Grok Imagine Video 1.5; Kling 4.0, 3.0 and 2.6; Kling 3.0 and 2.6 Motion Control; Seedance 2.5, 2.5 Flash, 2.0, 2.0 Fast and 2.0 Mini.

`src/core/generation-providers/genway-models.ts` holds the facts the catalog and the adapter share: Genway key, accepted options, reference counts and prompt limits. `src/core/effects/effect-registry.ts` defines the user-facing names and option values. Both follow the API reference, not a live sync with `GET /v1/models`, so check that endpoint before updating the catalog. That endpoint needs no key. Where the two differ, the catalog follows the live list: on 2026-12-29 it accepted 4 to 10 seconds for Muse Video, while the reference still says 4 to 30.

Models from the earlier BeatAPI catalog that Genway does not serve cannot be used for new generations. Existing cards and history that name them stay readable, and a card must be switched to another model explicitly. A BeatAPI generation that was still running during the upgrade is shown as failed with a reason, because BeatDesign no longer contacts BeatAPI. Its stored history row is not changed.

Studio does not list the two motion control models, because it has no way to attach a video. Canvas and MCP offer them. A Sound on/off option appears only for models where Genway accepts both values.

Genway has no video analysis, so Studio, Canvas and MCP do not offer it. Analysis cards and reports created earlier still open.

### Turning models off

The Models tab in Connections switches image generation, video generation and each model. Everything is on by default, and a model added to the catalog later starts on. A kind whose models are all off counts as off.

Canvas and Studio pickers, the default model of new cards and the MCP model list skip what is off; `bdesign_generation_model_get` reports it as `available: false`. Precheck and MCP submit refuse it, so the switch also holds for existing cards and Editor AI redo (which needs Muse Video). Jobs already submitted keep running. The setting lives in the local `config` table under `GENERATION_MODULES`, is read on every check because MCP runs as its own process, and is served by `/api/config/modules`.

### How references are sent

| Model type | Mapping |
| --- | --- |
| Frames only (Veo 3.1 Lite, Kling 4.0, 3.0 and 2.6) | Without a frame directive, images in order become the first frame, then the last frame. A directive such as `@Image2 as the first frame` decides which image is which; with two images, one directive also settles the other frame. |
| Frames and references (Muse Video, Grok Imagine Video 1.5, Seedance) | Without a frame directive, every image is a generic reference. With one, the directives must cover every attached image, or precheck refuses the request; the two sets are never mixed in one job. Muse Video takes a first frame only. |
| Motion control | The image is the first frame and the video is the motion source. |
| Images | Every image is a generic reference. |

Only the wording `@ImageN as the first frame` or `@ImageN as the last frame` counts as a frame directive; the word "the" is optional. Precheck also refuses a last frame without a first frame, a directive for an image that is not attached, and two images named for the same frame.

Apart from motion control, Muse Video is the only model that accepts video references, and it is the only one that accepts audio.

Editor AI redo runs on Muse Video. It extracts the selected range, sends it as a video reference, and needs a selection of 4 to 10 seconds. Unless the user's prompt already names `@Video1`, `Edit @Video1.` is added in front of it.

## Storage

Storage is configured separately from the API key:

- `genway` (default) uploads each reference to Genway, and the job names it by upload ID.
- `s3` sends references to your own public R2/S3-compatible bucket. BeatDesign then reads each file from its public URL and uploads it to Genway, so Genway receives a copy in both modes. The bucket needs a public HTTPS base URL on the default port, normally an R2 custom domain or public bucket domain; the settings form refuses anything else. Its credentials are encrypted in local SQLite, not read from environment files.

References can be JPEG, PNG and WebP pictures and MP3 and WAV sounds up to 50 MB, and MP4 and MOV clips up to 100 MB. Kling models and Veo 3.1 Lite take only JPEG and PNG pictures. Precheck refuses anything else before any upload. A model can have further limits, such as pixel size or a lower file size, which Genway checks when the job is submitted. Uploads cost no credits, so BeatDesign retries one after a network error, throttling or a Genway server error.

Selecting a file never uploads it. Precheck creates a one-time SQLite generation intent that binds the project, model, upload count, uploaded references and final submission. References are uploaded only after that, immediately before the job is created, and they are not indexed as project Assets until Genway accepts the job.

## Adding another provider

An API with a different request or polling contract needs its own adapter. Register it in `src/config/generation-providers.ts`, bind only the logical models it supports, and change `ACTIVE_GENERATION_PROVIDER_ID` in the same file. An unknown configured ID fails explicitly, so a task cannot reach another provider by accident.

A provider definition owns adapter construction, readiness checks, parameter and reference file validation, model bindings, upstream model names and upload paths. Keep the binding metadata browser-safe and wrap server implementations in TanStack `createServerOnlyFn`, so model discovery cannot import the database or credentials into the browser.

Switching providers does not change Canvas nodes, Editor clips, Asset IDs or MCP requests. Each submitted task records its provider and model, so polling does not silently follow a later default-provider change.
