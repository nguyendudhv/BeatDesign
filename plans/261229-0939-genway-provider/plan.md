# Genway as the only remote generation provider

Branch: `feat/genway-provider`. API reference: `docs/api-genway-reference.md`.
Baseline on `main`: `pnpm typecheck` passes, `pnpm test` 517/517.

## Outcome

Image and video generation run through `https://api.genway.io`. No runtime code
path calls `api.beatapi.io`. Canvas, Editor, Studio, Assets, MCP and the
asset-first contract keep working as before.

## Non-goals

- Price quote UI, balance display, job cancel/delete from the workspace.
- Database schema changes.
- Renaming branding, component names or i18n key namespaces that contain "BeatAPI".

## Acceptance criteria

1. Connections dialog stores a Genway key (encrypted), tested with `GET /v1/me`.
2. All 24 models in `src/core/generation-providers/genway-models.ts` are selectable
   with only the options Genway accepts for each.
3. Local references reach Genway as `uploadId` (picture upload, or multi-part
   clip/sound upload).
4. Jobs are created with an `Idempotency-Key`, polled, and outputs saved into
   project-local storage. A transient poll error never marks a paid job failed.
5. Video analysis is unavailable (Genway has none) and the UI does not offer it.
6. `pnpm typecheck`, `pnpm test`, `pnpm i18n:check`, `pnpm build` pass.

## Cross-teammate contract

| Item | Value |
|------|-------|
| Provider id / label | `genway` / `Genway` |
| Base URL (fixed) | `https://api.genway.io`, exported as `DEFAULT_GENWAY_BASE_URL` from `core/beatcanvas/providers/provider-config.ts` |
| Config key | `GENWAY_API_KEY` |
| Config route | `/api/config/genway` GET `{baseUrl, apiKeyConfigured, apiKeyPreview}`, POST `{apiKey}` |
| Storage mode | `genway` (default, references go to Genway uploads) or `s3` (adapter imports the public URL into Genway) |
| Missing-key error | `Connect a Genway API key before generating.` |
| Key page | `https://console.genway.io/api` |
| Model facts | `core/generation-providers/genway-models.ts` (lead-owned, read-only for teammates) |
| Adapter input keys | unchanged: `prompt`, `aspect_ratio`, `wmDuration` (`"5s"`), `wmOutputQuality`, `quality`, `wmSound`, `characterOrientation`, `image_urls`, `video_urls`, `audio_urls`, `sourceVideoDurationSeconds` |

## Ownership (exclusive)

| Teammate | Files under `src/` unless noted |
|----------|---------------------------------|
| `provider-dev` | `core/adapters/**`, `core/generation-providers/**` (not `genway-models.ts`), `config/generation-providers.ts`, `core/effects/{genway-input-upload,provider-media-url,beatapi-input-upload,beatapi-media-url,output-storage,submit-generation,generation-upload-intent,project-reference-authorization,provider-controlled-concurrency,generation-provider-client-boundary}*`, `core/workspace-storage/**`, `core/beatcanvas/providers/**`, `routes/api/{config,storage,assets}/**`, `routes/api/-*.test.ts`, `modules/config/**`, `scripts/localize-project-media.ts` |
| `catalog-dev` | the rest of `core/effects/**`, the rest of `core/beatcanvas/**`, `core/{studio,editor,workspace-lib,commands,skills,workflows,organization,projects}/**`, `components/{beatcanvas,studio,editor}/**`, `mcp/**`, `routes/api/effects/**` |
| `ui-docs-dev` | `components/{app,home}/**`, `messages/*.json`, `docs/{PROVIDERS,ARCHITECTURE,PRODUCT_PLAN_AND_STATUS,RELEASE_SCOPE,MCP}.md`, `AGENTS.md`, `README*.md`, `CHANGELOG.md`, `integrations/**`, `tests/e2e/**` |

Need a change in someone else's file, or a new i18n key: message the owner.

## Status

| Phase | State |
|-------|-------|
| Contract | done |
| Implementation (3 teammates) | done |
| Review findings H2, H3, H4, M1, M2, MCP defaults | fixed |
| Review findings H1, M3, M4, M5, remaining lows | open; H1 needs the user's decision |
| Integration checks and browser check on synthetic data | done |
| Live Genway call | one Muse Image job succeeded (user); video and references not yet run |
| Commit | not made |
