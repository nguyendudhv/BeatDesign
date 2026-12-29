# Genway server provider: implementation report

Status: done. Nothing was committed.

The server now generates only through `https://api.genway.io`. The BeatAPI
adapter, provider, upload helper, config route and their tests are deleted. No
non-test source in `src/` or `scripts/` names a BeatAPI API or media host.

## Checks

- All tests in my files pass (82 at the last count), all with a stubbed fetch and a temporary database.
- The whole project typechecks, and the full suite passes (577 of 577).
- The running dev server regenerated `routeTree.gen.ts` (Git-ignored) with
  `/api/config/genway`, and its browser version of `genway-provider.ts` contains
  no server code.
- Not run: `pnpm build`, a browser check, any real Genway call.

## What was built

| File | Purpose |
|------|---------|
| `core/adapters/genway-client.ts` | HTTP client, readable messages per `error.code`, no API key in errors or logs |
| `core/adapters/genway-adapter.ts` | Request mapping, submit with retries, status normalization |
| `core/effects/genway-input-upload.ts` | Picture upload, clip/sound upload in pieces, import from a public URL |
| `core/effects/provider-media-url.ts` | Public-HTTPS check, applied to every redirect hop |
| `core/generation-providers/genway-provider.ts` | Provider definition and bindings from `GENWAY_MODELS` |
| `routes/api/config/genway.ts` | Key test with `GET /v1/me`, encrypted storage |

`storage/upload.ts` and the server submission now share one upload function.

## Protecting paid jobs

- The idempotency key is the generation id. Unconfirmed submits are retried five
  times with the same key and body.
- Once Genway accepts a job, its id is saved first. A later local error leaves
  the job to the poller; before, it was marked failed and its id was lost.
- Only Genway's own answer ends a job. Network errors, 429, 5xx and a rejected
  or missing key leave it processing.
- If a recorded upload no longer exists on Genway, the file is imported again and
  submitted once more under a new key. The refused submit was free.

## Ambiguous docs and what I chose

1. Veo 3.1 Lite with a first frame: the reference does not say `aspect` is
   ignored, so I send it. The lead approved this, and a test covers it.
2. Motion control lists only `orientation: video`, so `image` is refused at
   preflight and `durationS` is never sent.
3. `prompt.positive` is required and an empty value is not described, so an empty
   prompt is refused, including for motion control.
4. `succeeded` without files is reported as failed, with the job id in the message.

## Changes beyond the brief

- The local save limit for a generated image is 50 MB instead of 25 MB, because a
  4K PNG can exceed 25 MB and would then never be saved.
- A custom storage public URL must use the default HTTPS port.
- Precheck refuses references that cannot work, before any upload: AAC, M4A, OGG
  and WebM for every model, WebP for Kling and Veo, and files over the size limit.

## Known limits

- If all submit retries fail, the generation is marked failed with a warning that
  it may have been charged. The app does not look the job up afterwards.
- If the app stops between a submit and saving the job id, that job is not tracked.
- Changing to another Genway account ends jobs still running under the old key,
  because Genway answers `job_not_found`.
- BeatAPI jobs still pending in local history cannot finish. catalog-dev leaves
  the rows untouched and answers status requests with a clear message.
- The media check looks at the address, not at what the host name resolves to.
  Checking resolved addresses would break users behind fake-IP proxies.
- An old BeatAPI key stays encrypted in the local database, unused.

Docs impact: minor; ui-docs-dev owns those files.

## Results too large to save

A finished job whose file is over the local limit (50 MB picture, 100 MB clip)
now ends as failed after one download. The message contains the file's address,
so the user can fetch it before Genway deletes it. `output-storage.ts` reports
the case and catalog-dev's `generation-sync.ts` ends the job. ui-docs-dev found
the problem.

## Fixes after the code review

All in `genway-adapter.ts`. The failing tests were written first.

- **Frame directives (H4, M2).** A directive is followed exactly or refused at
  precheck, before any upload. With two images on Veo 3.1 Lite or Kling 4.0, 3.0
  and 2.6, one directive also settles the other frame. Attachment order applies
  only when the prompt has no directive. On Seedance, Grok Imagine Video and Muse
  Video, a directive that leaves an attached image out is refused. Also refused: a
  last frame without a first, a directive for an image that is not attached, and
  two images named for the same frame.
- **Charge warning (M1).** After any attempt with an unknown outcome, every later
  refusal shows the "may still have been created and charged" message.
- **Second charge path, not in the review.** When an unanswered attempt was
  followed by `reference_not_found`, the adapter uploaded again and submitted under
  a new key, which could charge twice. It now stops with the same warning.

Only `@ImageN as the first|last frame` counts as a directive, with or without
"the". Other wordings, such as "start with @Image2", fall back to attachment order.

Recovery of an unconfirmed submit (H1) is unchanged and waits for the user.
