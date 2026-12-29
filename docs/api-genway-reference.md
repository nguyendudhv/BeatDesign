# GenWay API

Base URL: `https://api.genway.io`

## Overview

The GenWay API generates videos and pictures from your own code — the same models, prices and credits as the website.

Every path is relative to `https://api.genway.io`. Requests and answers are JSON, except the uploads, and every time is ISO 8601 in UTC.

Call the API from your server. A key in a web page or a mobile app is a key anyone can copy, and browsers are refused.

## Authentication

Your key is on https://console.genway.io/api while you are signed in. Keep it secret: it acts as your account.

Send it on every request:

```bash
Authorization: Bearer YOUR_API_KEY
```

You have one key. Regenerating it replaces the old one at once. A key acts as your account: it spends your credits.

A key reaches the routes in this reference. Buying credits, redeeming codes and changing your profile stay on the website.

## Quick start

Price a job, submit it, then poll until it ends:

```bash
curl -X POST https://api.genway.io/v1/models/muse-video/quote \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"output":{"audio":true,"aspect":"16:9","durationS":10,"resolution":"720p"}}'

curl -X POST https://api.genway.io/v1/jobs \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{"model":"muse-video","prompt":{"positive":"A paper boat drifting down a rainy street at dusk"}}'

curl https://api.genway.io/v1/jobs/JOB_ID -H "Authorization: Bearer $API_KEY"
```

In Python:

```python
import time, uuid, requests

API = "https://api.genway.io"
HEADERS = {"Authorization": "Bearer YOUR_API_KEY"}

job = requests.post(f"{API}/v1/jobs", headers={**HEADERS, "Idempotency-Key": str(uuid.uuid4())}, json={
    "model": "muse-video",
    "prompt": {"positive": "A paper boat drifting down a rainy street at dusk"},
}).json()

while job["status"] in ("queued", "running"):
    time.sleep(5)
    job = requests.get(f"{API}/v1/jobs/{job['id']}", headers=HEADERS).json()

print(job["status"], [o["url"] for o in job["outputs"]])
```

## AI assistants (MCP)

AI assistants connect to this API as an MCP server at `https://api.genway.io/v1/mcp`. Your key goes in the `Authorization` header. They list models, price a job, upload its references, create it, wait for the result and read it back.

Claude Code:

```bash
claude mcp add --transport http video-api https://api.genway.io/v1/mcp --header "Authorization: Bearer YOUR_API_KEY"
```

Cursor, in `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "video-api": {
      "url": "https://api.genway.io/v1/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      }
    }
  }
}
```

- `list_models`, `get_account`, `quote` — read only, free
- `create_job` — spends the quote; waits up to about 45 seconds for the result unless `wait` is false
- `list_jobs` — your recent jobs, newest first, a page at a time (free)
- `get_job`, `cancel_job`, `delete_job` — read a job, stop one (its charge stays), or remove a finished one with its files
- `upload_file` — stores a picture, a clip or a sound from a public `https://` address; its `id` is a `references[].uploadId` (free)
- `delete_upload` — removes an upload of yours

A file on your computer, or a large clip, goes to the upload routes below: the assistant can run them for you.

Each tool is a route of this reference, with the same key, prices and limits. The protocol message itself is `POST /v1/mcp`; the assistant sends it for you.

## Jobs

A job moves `queued` → `running` → `succeeded`, `failed` or `cancelled`. A render has no time limit. A model that cannot be reached is tried again; one that stays that way ends the job `failed`, refunded.

Poll `GET /v1/jobs/{id}` every 5 to 10 seconds. A picture usually takes under a minute, a video one to five minutes. `progress` is what the model reports, and many report nothing until the end.

A `succeeded` job carries its files in `outputs`: permanent public links, plus two stills for a clip. Download them if you need them past the storefront's retention period; after it, the job reads `expired: true`.

To use a picture, a clip or a sound, upload it first and name it in `references` by `uploadId`; a result of yours is named by `assetId` (`outputs[].id`).

A model with a `reference_video` or an `audio` role reads its references by name in the prompt: `@Image1`, `@Video1`, `@Audio1`, each kind counted from 1 in the order of `references`.

## Credits

- `POST /v1/models/{key}/quote` answers the exact price of a configuration; a job is charged exactly that.
- Submitting charges the quote at once. A submit your balance cannot cover is refused with `insufficient_credits`.
- A failed job gives its credits back, once.
- A cancelled job keeps its charge: the model may already be rendering it.
- `GET /v1/me` answers your balance and when it lapses, if it does.

## Retries and idempotency

A network error after `POST /v1/jobs` leaves you not knowing whether the job was created. Send an `Idempotency-Key` header — a UUID you generate per job — and retry with the same key and the same body: the answer is the first job, charged once.

The same key with a different body is `409 idempotency_mismatch`; a retry while the first call is still running is `409 idempotency_in_progress`.

## Errors

Every answer that is not 2xx carries one stable code, and `params` with the numbers it names:

```json
{
  "error": {
    "code": "insufficient_credits",
    "params": {
      "required": 200,
      "balance": 120
    }
  }
}
```

Read `error.code`, never the HTTP message. The full list is at the end of this reference.

## When a job fails

A `failed` job says why in `error.code`. Every failed job is refunded.

| Code | Meaning |
| --- | --- |
| `generation_failed` | The generation did not complete. Retrying usually works. |
| `blocked` | The model refused the prompt or a picture under its content policy. |
| `bad_params` | The model refused these settings. |
| `prompt_conflict` | The prompt asks for another aspect ratio or length than the request sets; make them agree. |
| `reference_rejected` | The model could not use a picture or clip you sent. |
| `reference_not_found` | A reference was deleted before the job ran. |
| `model_unavailable` | The model stopped being served while the job waited. |

## Limits

| What | Limit | Answer when over |
| --- | --- | --- |
| Requests | 1200 a minute per account | `429 rate_limited` |
| Submits | 600 a minute per account | `429 too_many_jobs` |
| Jobs queued or running at once | 100 per account | `429 too_many_in_flight` |
| Uploads at once | 4 per account; no limit a minute or a day | `429 too_many_uploads` |
| JSON body | 100 KB | `413 request_too_large` |

Each model also has its own limits — prompt length, file formats and sizes — stated under it in "Models".

## Models

### List models

`GET /v1/models`

Every model this storefront lists, with its options and the price of its cheapest configuration.

The "Models" section of this reference states each model's options, references and limits in words.

**Answer** (`200`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `data` | object[] | yes | Every model this storefront lists. |
| `data[].id` | string | yes | The model key you submit with. |
| `data[].name` | string | yes | Its display name. |
| `data[].family` | string | yes | Its family. |
| `data[].kind` | string | yes | `image` or `video`. One of: `video`, `image`. |
| `data[].status` | string | yes | `active`, or `maintenance` (listed, refused at submit). One of: `active`, `maintenance`. |
| `data[].description` | string \| null | no | A short description. |
| `data[].translations` | object | no |  |
| `data[].paramSchema` | object | yes | The model's options, references and limits, as the console reads them. The "Models" section of this reference states them in words. |
| `data[].creditCost` | integer \| null | no | Credits for the cheapest configuration; `null` = not on sale (a submit is refused). |

```json
{
  "data": [
    {
      "id": "grok-image-2.0",
      "name": "Grok Imagine Image 2.0",
      "family": "grok",
      "kind": "image",
      "status": "active",
      "description": "Pictures from words, or edits of up to five of yours.",
      "paramSchema": {
        "v": 1,
        "params": {
          "type": "object",
          "properties": {
            "aspect": {
              "type": "string",
              "enum": [
                "auto",
                "16:9",
                "9:16",
                "4:3",
                "21:9"
              ],
              "default": "auto"
            },
            "quality": {
              "type": "string",
              "enum": [
                "auto",
                "medium"
              ],
              "default": "auto"
            },
            "resolution": {
              "type": "string",
              "enum": [
                "1k",
                "1.5k",
                "2k"
              ],
              "default": "1k"
            }
          }
        },
        "inputs": {
          "modes": [
            "text_to_image",
            "references"
          ],
          "roles": [
            "reference"
          ],
          "max_references": 5,
          "pattern": "pool",
          "slots": [
            {
              "role": "reference",
              "max": 5
            }
          ],
          "image": {
            "formats": [
              "jpeg",
              "png",
              "webp"
            ],
            "max_bytes": 10485760
          }
        },
        "limits": {}
      },
      "creditCost": 5
    }
  ]
}
```

```bash
curl -X GET "https://api.genway.io/v1/models" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

### Price a configuration

`POST /v1/models/{key}/quote`

The exact credits a job with these options costs — the same figure submit charges. It moves no credits.

`credits: null` means a submit would be refused: the model cannot make that combination, or is not on sale right now.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `key` | path | string | yes | The model key. |

**Body** (`application/json`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `output` | object | no | The `output` you would submit. Left out, the model's defaults. |
| `output.aspect` | string | no | Aspect ratio, e.g. `16:9`. |
| `output.resolution` | string | no | e.g. `720p`, `1080p`, `1k`. |
| `output.durationS` | integer | no | Clip length in seconds. |
| `output.fps` | integer | no | Frames per second. |
| `output.audio` | boolean | no | Generate sound with the video. |
| `output.count` | integer | no | How many pictures. |
| `output.size` | string | no | Picture size, for models that take one. |
| `output.quality` | string | no | Quality tier, for models that take one. |
| `output.background` | string | no | Background, for models that take one. |
| `output.orientation` | string | no | Motion control: follow the clip's facing (`video`) or the picture's (`image`). |
| `roles` | string[] | no | The `role` of each reference you would submit: some fix an option, and with it the price. |

```json
{
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 10,
    "resolution": "720p"
  }
}
```

**Answer** (`200`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `credits` | integer \| null | yes | Credits, or `null` when a submit would be refused. |

```json
{
  "credits": 2
}
```

**Errors:** `model_not_found`, `param_unsupported`, `param_value_unsupported`, `reference_role_unsupported`

```bash
curl -X POST "https://api.genway.io/v1/models/muse-video/quote" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"output":{"audio":true,"aspect":"16:9","durationS":10,"resolution":"720p"}}'
```

## Jobs

### Create a job

`POST /v1/jobs`

Starts a generation and charges its quote at once. The answer is the job, `queued`; poll `GET /v1/jobs/{id}` until it ends.

Send an `Idempotency-Key` header to make a retry safe: the same key with the same body answers the first job for 24 hours instead of starting and charging a second.

A request the model cannot serve is refused before anything is charged.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `Idempotency-Key` | header | string | no | Up to 64 letters, digits, `_`, `-`, `.`, `:` — a UUID you generate per job. |

**Body** (`application/json`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `model` | string | yes | The model key, from `GET /v1/models`. |
| `mode` | string | no | Ignored: the server derives the mode from the references you send. One of: `text_to_video`, `image_to_video`, `frames`, `references`, `extend`, `edit`, `motion_control`, `text_to_image`. |
| `prompt` | object | yes | What to generate. |
| `prompt.positive` | string | yes | The prompt. The model's own length limit applies (see the model). |
| `prompt.negative` | string | no | What to avoid, for models that take it (Kling). |
| `references` | object[] | no | Pictures, clips or sounds the model starts from or follows, in the order the prompt counts them. Upload them first (see "Uploads"), or name a result of yours. |
| `references[].role` | string | yes | The slot: `first_frame`, `reference`, `reference_video`, `audio`, `source_video`… The model lists the roles it takes. One of: `first_frame`, `last_frame`, `source_image`, `source_video`, `reference_video`, `reference`, `subject`, `environment`, `motion`, `style`, `audio`, `mask`. |
| `references[].kind` | string | no | Optional; the server reads it from the file. One of: `video`, `image`, `audio`. |
| `references[].uploadId` | string | no | An upload of yours. |
| `references[].assetId` | string | no | A result of yours (`outputs[].id`). |
| `output` | object | no | The model's options. A key you leave out takes the model's default; a key the model does not take is refused. |
| `output.aspect` | string | no | Aspect ratio, e.g. `16:9`. |
| `output.resolution` | string | no | e.g. `720p`, `1080p`, `1k`. |
| `output.durationS` | integer | no | Clip length in seconds. |
| `output.fps` | integer | no | Frames per second. |
| `output.audio` | boolean | no | Generate sound with the video. |
| `output.count` | integer | no | How many pictures. |
| `output.size` | string | no | Picture size, for models that take one. |
| `output.quality` | string | no | Quality tier, for models that take one. |
| `output.background` | string | no | Background, for models that take one. |
| `output.orientation` | string | no | Motion control: follow the clip's facing (`video`) or the picture's (`image`). |

```json
{
  "model": "muse-video",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 10,
    "resolution": "720p"
  }
}
```

**Answer** (`201`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | The job id. |
| `status` | string | yes | `queued` → `running` → `succeeded`, `failed` or `cancelled`. One of: `queued`, `running`, `succeeded`, `failed`, `cancelled`. |
| `progress` | integer | yes | 0–100, as far as the model reports it; many report nothing until the end. |
| `outputs` | object[] | yes | The results, once `succeeded`. |
| `outputs[].id` | string | yes | The result id: pass it as `assetId` to use the result as a reference. |
| `outputs[].kind` | string | yes | `image` or `video`. One of: `video`, `image`. |
| `outputs[].url` | string | yes | A permanent public link to the file. |
| `outputs[].posterUrl` | string | no | A still, 640 px on the long edge. |
| `outputs[].posterSmUrl` | string | no | A still, 320 px on the long edge. |
| `outputs[].width` | integer | no | Pixels. |
| `outputs[].height` | integer | no | Pixels. |
| `outputs[].durationS` | number | no | A clip's length in seconds. |
| `outputs[].fps` | integer | no | A clip's frame rate. |
| `outputs[].bytes` | integer | no | The file's size. |
| `expired` | boolean | no | True when the result files were deleted after the storefront's retention period. The charge stands. |
| `usage` | object | yes | What the job cost. |
| `usage.credits` | integer | yes | Credits charged at submit. A failed job gives them back. |
| `request` | object | no | The request as the job runs it, every `output` key filled — the body of "Create a job", plus the `mode` the server derived. |
| `meta` | object | yes | Timestamps and the model. |
| `meta.model` | string | yes | The model key. |
| `meta.createdAt` | string | yes | ISO 8601. |
| `meta.finishedAt` | string | no | ISO 8601, once the job ended. |
| `error` | object \| null | no | Why a failed job failed: `code` and `params`. See "When a job fails". |
| `error.code` | string | yes |  |
| `error.params` | object | no |  |
| `error.message` | string | no |  |

```json
{
  "id": "0b9e3c2a-5f4d-4c1e-9a7b-2d8f6e1a3c55",
  "status": "queued",
  "progress": 0,
  "outputs": [],
  "usage": {
    "credits": 2
  },
  "request": {
    "model": "muse-video",
    "mode": "text_to_video",
    "prompt": {
      "positive": "A paper boat drifting down a rainy street at dusk"
    },
    "output": {
      "audio": true,
      "aspect": "16:9",
      "durationS": 10,
      "resolution": "720p"
    }
  },
  "meta": {
    "model": "muse-video",
    "createdAt": "2026-11-10T08:12:04.511Z"
  },
  "error": null
}
```

**Errors:** `model_not_found`, `model_unavailable`, `maintenance`, `mode_unsupported`, `param_unsupported`, `param_value_unsupported`, `prompt_too_long`, `negative_prompt_too_long`, `reference_source_required`, `reference_not_found`, `reference_role_unsupported`, `references_mixed`, `too_many_references`, `last_frame_needs_first`, `reference_kind_mismatch`, `reference_format_unsupported`, `reference_too_large`, `reference_too_small`, `reference_dimensions_unsupported`, `reference_aspect_unsupported`, `reference_too_long`, `reference_too_short`, `reference_rejected`, `references_too_large`, `insufficient_credits`, `too_many_jobs`, `too_many_in_flight`, `too_many_refusals`, `idempotency_in_progress`, `idempotency_mismatch`

```bash
curl -X POST "https://api.genway.io/v1/jobs" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"model":"muse-video","prompt":{"positive":"A paper boat drifting down a rainy street at dusk"},"output":{"audio":true,"aspect":"16:9","durationS":10,"resolution":"720p"}}'
```

### Get a job

`GET /v1/jobs/{id}`

One job: its status, progress and, once `succeeded`, its results.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | The job id. |

**Answer** (`200`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | The job id. |
| `status` | string | yes | `queued` → `running` → `succeeded`, `failed` or `cancelled`. One of: `queued`, `running`, `succeeded`, `failed`, `cancelled`. |
| `progress` | integer | yes | 0–100, as far as the model reports it; many report nothing until the end. |
| `outputs` | object[] | yes | The results, once `succeeded`. |
| `outputs[].id` | string | yes | The result id: pass it as `assetId` to use the result as a reference. |
| `outputs[].kind` | string | yes | `image` or `video`. One of: `video`, `image`. |
| `outputs[].url` | string | yes | A permanent public link to the file. |
| `outputs[].posterUrl` | string | no | A still, 640 px on the long edge. |
| `outputs[].posterSmUrl` | string | no | A still, 320 px on the long edge. |
| `outputs[].width` | integer | no | Pixels. |
| `outputs[].height` | integer | no | Pixels. |
| `outputs[].durationS` | number | no | A clip's length in seconds. |
| `outputs[].fps` | integer | no | A clip's frame rate. |
| `outputs[].bytes` | integer | no | The file's size. |
| `expired` | boolean | no | True when the result files were deleted after the storefront's retention period. The charge stands. |
| `usage` | object | yes | What the job cost. |
| `usage.credits` | integer | yes | Credits charged at submit. A failed job gives them back. |
| `request` | object | no | The request as the job runs it, every `output` key filled — the body of "Create a job", plus the `mode` the server derived. |
| `meta` | object | yes | Timestamps and the model. |
| `meta.model` | string | yes | The model key. |
| `meta.createdAt` | string | yes | ISO 8601. |
| `meta.finishedAt` | string | no | ISO 8601, once the job ended. |
| `error` | object \| null | no | Why a failed job failed: `code` and `params`. See "When a job fails". |
| `error.code` | string | yes |  |
| `error.params` | object | no |  |
| `error.message` | string | no |  |

```json
{
  "id": "0b9e3c2a-5f4d-4c1e-9a7b-2d8f6e1a3c55",
  "status": "succeeded",
  "progress": 100,
  "outputs": [
    {
      "id": "9d2c4e1f-8a7b-4c3d-a5e6-1f0b9c8d7e6a",
      "kind": "video",
      "url": "https://media.example.com/2026/11/10/5c1e8f2a.mp4",
      "posterUrl": "https://media.example.com/2026/11/10/5c1e8f2a-poster.jpg",
      "posterSmUrl": "https://media.example.com/2026/11/10/5c1e8f2a-poster_sm.jpg",
      "width": 1280,
      "height": 720,
      "durationS": 10,
      "fps": 24,
      "bytes": 6482113
    }
  ],
  "usage": {
    "credits": 2
  },
  "request": {
    "model": "muse-video",
    "mode": "text_to_video",
    "prompt": {
      "positive": "A paper boat drifting down a rainy street at dusk"
    },
    "output": {
      "audio": true,
      "aspect": "16:9",
      "durationS": 10,
      "resolution": "720p"
    }
  },
  "meta": {
    "model": "muse-video",
    "createdAt": "2026-11-10T08:12:04.511Z",
    "finishedAt": "2026-11-10T08:13:31.902Z"
  },
  "error": null
}
```

**Errors:** `job_not_found`

```bash
curl -X GET "https://api.genway.io/v1/jobs/ID" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

### List jobs

`GET /v1/jobs`

Your jobs, newest first, a page at a time. Pass `page.cursor` back as `cursor` for the next page while `page.hasMore` is true.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `limit` | query | integer | no | 1–100, default 24. |
| `cursor` | query | string | no | The previous page's `page.cursor`. |

**Answer** (`200`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `data` | object[] | yes | Jobs, newest first. |
| `data[].id` | string | yes | The job id. |
| `data[].status` | string | yes | `queued` → `running` → `succeeded`, `failed` or `cancelled`. One of: `queued`, `running`, `succeeded`, `failed`, `cancelled`. |
| `data[].progress` | integer | yes | 0–100, as far as the model reports it; many report nothing until the end. |
| `data[].outputs` | object[] | yes | The results, once `succeeded`. |
| `data[].expired` | boolean | no | True when the result files were deleted after the storefront's retention period. The charge stands. |
| `data[].usage` | object | yes | What the job cost. |
| `data[].request` | object | no | The request as the job runs it, every `output` key filled — the body of "Create a job", plus the `mode` the server derived. |
| `data[].meta` | object | yes | Timestamps and the model. |
| `data[].error` | object \| null | no | Why a failed job failed: `code` and `params`. See "When a job fails". |
| `page` | object | yes | Where the next page starts. |
| `page.cursor` | string \| null | yes | Pass as `cursor`; null on the last page. |
| `page.hasMore` | boolean | yes | Whether another page exists. |

```json
{
  "data": [
    {
      "id": "0b9e3c2a-5f4d-4c1e-9a7b-2d8f6e1a3c55",
      "status": "succeeded",
      "progress": 100,
      "outputs": [
        {
          "id": "9d2c4e1f-8a7b-4c3d-a5e6-1f0b9c8d7e6a",
          "kind": "video",
          "url": "https://media.example.com/2026/11/10/5c1e8f2a.mp4",
          "posterUrl": "https://media.example.com/2026/11/10/5c1e8f2a-poster.jpg",
          "posterSmUrl": "https://media.example.com/2026/11/10/5c1e8f2a-poster_sm.jpg",
          "width": 1280,
          "height": 720,
          "durationS": 10,
          "fps": 24,
          "bytes": 6482113
        }
      ],
      "usage": {
        "credits": 2
      },
      "request": {
        "model": "muse-video",
        "mode": "text_to_video",
        "prompt": {
          "positive": "A paper boat drifting down a rainy street at dusk"
        },
        "output": {
          "audio": true,
          "aspect": "16:9",
          "durationS": 10,
          "resolution": "720p"
        }
      },
      "meta": {
        "model": "muse-video",
        "createdAt": "2026-11-10T08:12:04.511Z",
        "finishedAt": "2026-11-10T08:13:31.902Z"
      },
      "error": null
    }
  ],
  "page": {
    "cursor": "MjAyNi0xMS0xMFQwODoxMjowNC41MTFafDBiOWUzYzJh",
    "hasMore": true
  }
}
```

```bash
curl -X GET "https://api.genway.io/v1/jobs" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

### Cancel a job

`POST /v1/jobs/{id}/cancel`

Stops a queued or running job. A cancelled job keeps its charge: the model may already be rendering it.

The answer is the job; cancelling a job that already ended changes nothing.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | The job id. |

**Answer** (`201`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | The job id. |
| `status` | string | yes | `queued` → `running` → `succeeded`, `failed` or `cancelled`. One of: `queued`, `running`, `succeeded`, `failed`, `cancelled`. |
| `progress` | integer | yes | 0–100, as far as the model reports it; many report nothing until the end. |
| `outputs` | object[] | yes | The results, once `succeeded`. |
| `outputs[].id` | string | yes | The result id: pass it as `assetId` to use the result as a reference. |
| `outputs[].kind` | string | yes | `image` or `video`. One of: `video`, `image`. |
| `outputs[].url` | string | yes | A permanent public link to the file. |
| `outputs[].posterUrl` | string | no | A still, 640 px on the long edge. |
| `outputs[].posterSmUrl` | string | no | A still, 320 px on the long edge. |
| `outputs[].width` | integer | no | Pixels. |
| `outputs[].height` | integer | no | Pixels. |
| `outputs[].durationS` | number | no | A clip's length in seconds. |
| `outputs[].fps` | integer | no | A clip's frame rate. |
| `outputs[].bytes` | integer | no | The file's size. |
| `expired` | boolean | no | True when the result files were deleted after the storefront's retention period. The charge stands. |
| `usage` | object | yes | What the job cost. |
| `usage.credits` | integer | yes | Credits charged at submit. A failed job gives them back. |
| `request` | object | no | The request as the job runs it, every `output` key filled — the body of "Create a job", plus the `mode` the server derived. |
| `meta` | object | yes | Timestamps and the model. |
| `meta.model` | string | yes | The model key. |
| `meta.createdAt` | string | yes | ISO 8601. |
| `meta.finishedAt` | string | no | ISO 8601, once the job ended. |
| `error` | object \| null | no | Why a failed job failed: `code` and `params`. See "When a job fails". |
| `error.code` | string | yes |  |
| `error.params` | object | no |  |
| `error.message` | string | no |  |

```json
{
  "id": "0b9e3c2a-5f4d-4c1e-9a7b-2d8f6e1a3c55",
  "status": "cancelled",
  "progress": 100,
  "outputs": [],
  "usage": {
    "credits": 2
  },
  "request": {
    "model": "muse-video",
    "mode": "text_to_video",
    "prompt": {
      "positive": "A paper boat drifting down a rainy street at dusk"
    },
    "output": {
      "audio": true,
      "aspect": "16:9",
      "durationS": 10,
      "resolution": "720p"
    }
  },
  "meta": {
    "model": "muse-video",
    "createdAt": "2026-11-10T08:12:04.511Z",
    "finishedAt": "2026-11-10T08:13:31.902Z"
  },
  "error": null
}
```

**Errors:** `job_not_found`

```bash
curl -X POST "https://api.genway.io/v1/jobs/ID/cancel" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

### Delete a job

`DELETE /v1/jobs/{id}`

Deletes a finished job and its result files. Nothing is refunded.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | The job id. |

**Answer** (`200`)

```json
{
  "ok": true
}
```

**Errors:** `job_not_found`, `job_in_flight`

```bash
curl -X DELETE "https://api.genway.io/v1/jobs/ID" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

## Uploads

### Upload a picture

`POST /v1/uploads`

A picture to use as a reference: JPEG, PNG or WebP, sent as `multipart/form-data`. Its metadata is removed before it is stored.

The model's own limits (format, size, pixels) are checked when you submit the job that names it.

**Body** (`multipart/form-data`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `file` | file | yes | The picture. |

**Answer** (`201`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | The upload id: pass it as `references[].uploadId`. |
| `kind` | string | yes | `image`, `video` or `audio`. One of: `video`, `image`, `audio`. |
| `url` | string | yes | A permanent public link to the stored file. |
| `durationS` | number | no | A clip's or a sound's length in seconds. |

```json
{
  "id": "6f1d2a9c-3b4e-4d8a-b2c1-7e5f9a0d4b12",
  "kind": "image",
  "url": "https://media.example.com/uploads/2026/11/10/8b2f.png"
}
```

**Errors:** `file_required`, `file_too_large`, `unsupported_format`, `too_many_uploads`

```bash
curl -X POST "https://api.genway.io/v1/uploads" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -F "file=@picture.png"
```

### Start a clip or sound upload

`POST /v1/uploads/video/init`

A clip (MP4 or MOV) or a sound (MP3 or WAV, `kind: "audio"`) goes up in pieces, whatever its size: start here with its size in bytes, send each piece, then complete.

The answer names the piece size and count. The session lasts an hour.

**Body** (`application/json`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `bytes` | integer | yes | The file's size in bytes. |
| `kind` | string | no | `video` (the default) or `audio`. One of: `video`, `audio`. |

```json
{
  "bytes": 41943040
}
```

**Answer** (`201`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | The upload session id. |
| `partBytes` | integer | yes | Every piece is exactly this many bytes, except the last. |
| `parts` | integer | yes | How many pieces. |

```json
{
  "id": "2a7c9e1b-4d3f-4b6a-8c2e-9f1d0a3b5c7e",
  "partBytes": 16777216,
  "parts": 3
}
```

**Errors:** `file_too_large`

```bash
curl -X POST "https://api.genway.io/v1/uploads/video/init" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"bytes":41943040}'
```

### Send a piece

`PUT /v1/uploads/video/{id}/parts/{n}`

Piece `n` (from 1) as the raw request body, `Content-Type: application/octet-stream`. Each piece must be exactly `partBytes` long, the last one the remainder.

Sending a piece again replaces it: a piece that failed is retried alone.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | The upload session id. |
| `n` | path | integer | yes | The piece number, from 1. |

**Body** (`application/octet-stream`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `(body)` | bytes | yes | The piece's bytes. |

**Answer** (`200`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `part` | integer | yes | The piece stored. |

```json
{
  "part": 1
}
```

**Errors:** `upload_not_found`, `invalid_params`, `too_many_uploads`

```bash
curl -X PUT "https://api.genway.io/v1/uploads/video/ID/parts/1" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/octet-stream" \
  --data-binary @piece-1.bin
```

### Complete a clip or sound upload

`POST /v1/uploads/video/{id}/complete`

Joins the pieces and stores the file. A missing piece is `invalid_params` with `params.missing` listing it; the session stays open for it.

The answer is the upload, with the file's length. A file refused here (`unsupported_format`) closes the session: start again from the first step.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | The upload session id. |

**Answer** (`201`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | The upload id: pass it as `references[].uploadId`. |
| `kind` | string | yes | `image`, `video` or `audio`. One of: `video`, `image`, `audio`. |
| `url` | string | yes | A permanent public link to the stored file. |
| `durationS` | number | no | A clip's or a sound's length in seconds. |

```json
{
  "id": "6f1d2a9c-3b4e-4d8a-b2c1-7e5f9a0d4b12",
  "kind": "video",
  "url": "https://media.example.com/uploads/2026/11/10/8b2f.mp4",
  "durationS": 6.2
}
```

**Errors:** `upload_not_found`, `invalid_params`, `unsupported_format`, `too_many_uploads`

```bash
curl -X POST "https://api.genway.io/v1/uploads/video/ID/complete" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

### Abort a clip or sound upload

`DELETE /v1/uploads/video/{id}`

Drops an upload session and the pieces sent so far.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | The upload session id. |

**Answer** (`200`)

```json
{
  "ok": true
}
```

**Errors:** `upload_not_found`

```bash
curl -X DELETE "https://api.genway.io/v1/uploads/video/ID" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

### Delete an upload

`DELETE /v1/uploads/{id}`

Deletes a stored picture, clip or sound. A job that already used it keeps its result.

**Parameters**

| Name | In | Type | Required | Description |
| --- | --- | --- | --- | --- |
| `id` | path | string | yes | The upload id. |

**Answer** (`200`)

```json
{
  "ok": true
}
```

**Errors:** `upload_not_found`

```bash
curl -X DELETE "https://api.genway.io/v1/uploads/ID" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

## Account

### Get your balance

`GET /v1/me`

Your account and credit balance. Credits are bought on the storefront, not through the API.

**Answer** (`200`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | string | yes | Your account id. |
| `tenantId` | string | yes | The storefront's id. |
| `email` | string | yes | Your sign-in e-mail. |
| `displayName` | string \| null | yes | Your name. |
| `avatarUrl` | string \| null | yes | Your picture. |
| `role` | string | yes | Your role. One of: `user`, `admin`, `operator`. |
| `locale` | string | yes | Your interface language. One of: `vi`, `en`. |
| `creditBalance` | integer | yes | Credits left. |
| `creditExpiresAt` | string \| null | yes | When the whole balance lapses, if it does (ISO 8601). |

```json
{
  "id": "4c8e2a1f-9b3d-4f7a-a6c5-0e2d8b9f1a34",
  "tenantId": "7e1a9c3b-2d4f-4a8e-b5c6-3f0d9e2a1b47",
  "email": "you@example.com",
  "displayName": "Your Name",
  "avatarUrl": null,
  "role": "user",
  "locale": "en",
  "creditBalance": 4800,
  "creditExpiresAt": "2027-01-09T00:00:00.000Z"
}
```

```bash
curl -X GET "https://api.genway.io/v1/me" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

## MCP endpoint

### MCP message

`POST /v1/mcp`

The Model Context Protocol endpoint (Streamable HTTP, stateless). An AI assistant sends its messages here: `initialize`, then `tools/list` and `tools/call`.

The tools are the routes of this reference: `list_models`, `get_account`, `quote`, `create_job` (waits up to about 45 seconds for the result unless `wait` is false), `list_jobs`, `get_job`, `cancel_job`, `delete_job`, `upload_file` (a picture, a clip or a sound from a public `https://` address) and `delete_upload`. Each spends or reads exactly what its route does.

The `Accept` header names both types, as the protocol requires. The answer is one JSON-RPC message.

**Body** (`application/json`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `jsonrpc` | string | yes | Always `"2.0"`. |
| `id` | string \| number | no |  |
| `method` | string | yes | The MCP method, e.g. `tools/list` or `tools/call`. |
| `params` | object | no | The method's parameters. |

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/list"
}
```

**Answer** (`200`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `jsonrpc` | string | yes |  |
| `id` | string \| number \| null | yes |  |
| `result` | object | no | The method's result; for `tools/call`, `content` holds the tool's answer as JSON text. |
| `error` | object | no | Set when the message itself is refused. |
| `error.code` | number | yes |  |
| `error.message` | string | yes |  |

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "tools": [
      {
        "name": "list_models"
      }
    ]
  }
}
```

**Errors:** `invalid_api_key`, `url_not_allowed`, `url_unreachable`

```bash
curl -X POST "https://api.genway.io/v1/mcp" \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Accept: application/json, text/event-stream" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Models

Each model's `output` keys, references and limits. A key left out of `output` takes its default.

### Muse Image — `muse-image`

Picture, from 1 credit. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `21:9` | `1:1` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 10 |  |

- Pictures: JPEG, PNG, WEBP, up to 50 MB.

```json
{
  "model": "muse-image",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1"
  }
}
```

### Muse Video — `muse-video`

Video, from 1 credit. Modes: `text_to_video`, `image_to_video`, `references`, `extend`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true` | `true` |
| `aspect` | `16:9`, `9:16`, `1:1`, `21:9`, `4:3`, `3:4` | `16:9` |
| `durationS` | `4`, `5`, `6`, `7`, `8`, `9`, `10`, `11`, `12`, `13`, `14`, `15`, `16`, `17`, `18`, `19`, `20`, `21`, `22`, `23`, `24`, `25`, `26`, `27`, `28`, `29`, `30` | `10` |
| `resolution` | `720p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 | `start_frame` |
| `reference` | image | 20 | `media_reference` |
| `reference_video` | video | 5 | `media_reference` |
| `audio` | audio | 5 | `media_reference` |
| `source_video` | video | 1 | `extend` |

References of different input sets cannot be sent together.

- Pictures: JPEG, PNG, WEBP, up to 50 MB.
- Clips: MP4, MOV, at least 4 s, at most 30 s, 30 s for all clips of one request together.
- Sounds: MP3, WAV, 128 MB for all sounds of one request together.
- When `references` include `first_frame`, `aspect` is not used.
- When `references` include `source_video`, `aspect` is not used.

```json
{
  "model": "muse-video",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 10,
    "resolution": "720p"
  }
}
```

### Veo 3.1 Lite — `veo-3.1-lite`

Video, from 10 credits. Modes: `text_to_video`, `image_to_video`, `frames`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true` | `true` |
| `aspect` | `16:9`, `9:16` | `16:9` |
| `durationS` | `8` | `8` |
| `resolution` | `720p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 |  |
| `last_frame` | image | 1 |  |

- Pictures: JPEG, PNG, up to 20 MB.
- Prompt: up to 1,024 tokens (about four characters each).

```json
{
  "model": "veo-3.1-lite",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 8,
    "resolution": "720p"
  }
}
```

### Nano Banana Pro — `nano-banana-pro`

Picture, from 6 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `21:9`, `4:5`, `5:4` | `1:1` |
| `resolution` | `1k`, `2k`, `4k` | `1k` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `subject` | image | 5 |  |
| `reference` | image | 6 |  |
| `style` | image | 3 |  |

- Pictures: JPEG, PNG, WEBP, up to 15 MB.
- All pictures of one request together: up to 15 MB.
- Prompt: up to 65,536 tokens (about four characters each).

```json
{
  "model": "nano-banana-pro",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "resolution": "1k"
  }
}
```

### Nano Banana 2 — `nano-banana-2`

Picture, from 5 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `21:9`, `4:5`, `5:4` | `1:1` |
| `resolution` | `1k`, `2k`, `4k` | `1k` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `subject` | image | 4 |  |
| `reference` | image | 10 |  |

- Pictures: JPEG, PNG, WEBP, up to 15 MB.
- All pictures of one request together: up to 15 MB.
- Prompt: up to 131,072 tokens (about four characters each).

```json
{
  "model": "nano-banana-2",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "resolution": "1k"
  }
}
```

### Nano Banana 2 Lite — `nano-banana-2-lite`

Picture, from 4 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `21:9`, `4:5`, `5:4` | `1:1` |
| `resolution` | `1k` | `1k` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 14 |  |

- Pictures: JPEG, PNG, WEBP, up to 15 MB.
- All pictures of one request together: up to 15 MB.
- Prompt: up to 65,536 tokens (about four characters each).

```json
{
  "model": "nano-banana-2-lite",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "resolution": "1k"
  }
}
```

### Grok Imagine Image 2.0 — `grok-image-2.0`

Picture, from 5 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `auto`, `1:1`, `16:9`, `9:16`, `4:3` | `auto` |
| `quality` | `auto`, `low`, `medium` | `auto` |
| `resolution` | `1k`, `2k` | `1k` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 5 |  |

- Pictures: JPEG, PNG, WEBP, up to 10 MB.

```json
{
  "model": "grok-image-2.0",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "auto",
    "quality": "auto",
    "resolution": "1k"
  }
}
```

### Grok Imagine Video 1.5 — `grok-video-1.5`

Video, from 7 credits. Modes: `text_to_video`, `image_to_video`, `frames`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true`, `false` | `true` |
| `aspect` | `16:9`, `9:16`, `1:1` | `16:9` |
| `durationS` | `5`, `6`, `8`, `10`, `12`, `15` | `8` |
| `resolution` | `480p`, `720p`, `1080p` | `480p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 | `frames` |
| `last_frame` | image | 1 | `frames` |
| `reference` | image | 7 | `image_reference` |

References of different input sets cannot be sent together.

- Pictures: JPEG, PNG, WEBP, up to 10 MB.
- When `resolution` is `1080p`, `reference` and `last_frame` references are not accepted.
- When `references` include `first_frame`, `aspect` is not used.

```json
{
  "model": "grok-video-1.5",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 8,
    "resolution": "480p"
  }
}
```

### Kling 4.0 — `kling-4.0`

Video, from 264 credits. Modes: `text_to_video`, `image_to_video`, `frames`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true` | `true` |
| `aspect` | `16:9`, `9:16`, `1:1` | `16:9` |
| `durationS` | `3`, `5`, `10` | `5` |
| `resolution` | `720p`, `1080p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 |  |
| `last_frame` | image | 1 |  |

- Pictures: JPEG, PNG, up to 10 MB, shortest side at least 300 px, width ÷ height 0.4–2.5.
- Prompt: up to 8,000 tokens (about four characters each).
- When `references` include `first_frame`, `aspect` is not used.

```json
{
  "model": "kling-4.0",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 5,
    "resolution": "720p"
  }
}
```

### Kling 3.0 — `kling-3.0`

Video, from 250 credits. Modes: `text_to_video`, `image_to_video`, `frames`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true`, `false` | `false` |
| `aspect` | `16:9`, `9:16` | `16:9` |
| `durationS` | `5`, `8`, `10` | `5` |
| `resolution` | `720p`, `1080p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 |  |
| `last_frame` | image | 1 |  |

- Pictures: JPEG, PNG, up to 10 MB, shortest side at least 300 px, width ÷ height 0.4–2.5.
- Prompt: up to 2,500 characters.
- Negative prompt: up to 2,500 characters.
- When `references` include `first_frame`, `aspect` is not used.

```json
{
  "model": "kling-3.0",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": false,
    "aspect": "16:9",
    "durationS": 5,
    "resolution": "720p"
  }
}
```

### Kling 2.6 — `kling-2.6`

Video, from 125 credits. Modes: `text_to_video`, `image_to_video`, `frames`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true`, `false` | `false` |
| `aspect` | `16:9`, `9:16` | `16:9` |
| `durationS` | `5`, `10` | `5` |
| `resolution` | `720p`, `1080p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 |  |
| `last_frame` | image | 1 |  |

- Pictures: JPEG, PNG, up to 10 MB, shortest side at least 300 px, width ÷ height 0.4–2.5.
- Prompt: up to 2,500 characters.
- Negative prompt: up to 2,500 characters.
- When `references` include `first_frame`, `aspect` is not used.
- When `audio` is `true`, `resolution` is `1080p`.
- When `references` include `last_frame`, `audio` is `false` and `resolution` is `1080p`.

```json
{
  "model": "kling-2.6",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": false,
    "aspect": "16:9",
    "durationS": 5,
    "resolution": "720p"
  }
}
```

### Kling 3.0 Motion Control — `kling-motion-control-3.0`

Video, from 222 credits. Modes: `motion_control`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true`, `false` | `true` |
| `durationS` | `3`, `4`, `5`, `6`, `7`, `8`, `9`, `10`, `11`, `12`, `13`, `14`, `15`, `16`, `17`, `18`, `19`, `20`, `21`, `22`, `23`, `24`, `25`, `26`, `27`, `28`, `29`, `30` | `5` |
| `resolution` | `720p` | `720p` |
| `orientation` | `video` | `video` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 |  |
| `motion` | video | 1 |  |

- Pictures: JPEG, PNG, up to 10 MB, shortest side at least 300 px, longest side at most 65,536 px, width ÷ height 0.4–2.5.
- Clips: MP4, MOV, up to 100 MB, at least 3 s, at most 30 s.
- Prompt: up to 2,500 characters.
- When `orientation` is `video`, `durationS` is not used.

```json
{
  "model": "kling-motion-control-3.0",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "references": [
    {
      "role": "first_frame",
      "uploadId": "PICTURE_UPLOAD_ID"
    },
    {
      "role": "motion",
      "uploadId": "CLIP_UPLOAD_ID"
    }
  ],
  "output": {
    "audio": true,
    "resolution": "720p",
    "orientation": "video"
  }
}
```

### Kling 2.6 Motion Control — `kling-motion-control-2.6`

Video, from 126 credits. Modes: `motion_control`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true`, `false` | `true` |
| `durationS` | `3`, `4`, `5`, `6`, `7`, `8`, `9`, `10`, `11`, `12`, `13`, `14`, `15`, `16`, `17`, `18`, `19`, `20`, `21`, `22`, `23`, `24`, `25`, `26`, `27`, `28`, `29`, `30` | `5` |
| `resolution` | `720p` | `720p` |
| `orientation` | `video` | `video` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 |  |
| `motion` | video | 1 |  |

- Pictures: JPEG, PNG, up to 10 MB, shortest side at least 300 px, longest side at most 65,536 px, width ÷ height 0.4–2.5.
- Clips: MP4, MOV, up to 100 MB, at least 3 s, at most 30 s.
- Prompt: up to 2,500 characters.
- When `orientation` is `video`, `durationS` is not used.

```json
{
  "model": "kling-motion-control-2.6",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "references": [
    {
      "role": "first_frame",
      "uploadId": "PICTURE_UPLOAD_ID"
    },
    {
      "role": "motion",
      "uploadId": "CLIP_UPLOAD_ID"
    }
  ],
  "output": {
    "audio": true,
    "resolution": "720p",
    "orientation": "video"
  }
}
```

### Seedance 2.5 — `seedance-2.5`

Video, from 143 credits. Modes: `text_to_video`, `image_to_video`, `frames`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true` | `true` |
| `aspect` | `16:9`, `9:16` | `16:9` |
| `durationS` | `4`, `5`, `10` | `5` |
| `resolution` | `480p`, `720p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 | `frames` |
| `last_frame` | image | 1 | `frames` |
| `reference` | image | 16 | `image_reference` |

References of different input sets cannot be sent together.

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 300 px, longest side at most 6,000 px, width ÷ height 0.4–2.5.
- All pictures of one request together: up to 48 MB.
- When `references` include `first_frame`, `aspect` is not used.

```json
{
  "model": "seedance-2.5",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 5,
    "resolution": "720p"
  }
}
```

### Seedance 2.5 Flash — `seedance-2.5-flash`

Video, from 118 credits. Modes: `text_to_video`, `image_to_video`, `frames`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true` | `true` |
| `aspect` | `16:9`, `9:16` | `16:9` |
| `durationS` | `4`, `5`, `10` | `5` |
| `resolution` | `480p`, `720p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 | `frames` |
| `last_frame` | image | 1 | `frames` |
| `reference` | image | 10 | `image_reference` |

References of different input sets cannot be sent together.

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 300 px, longest side at most 6,000 px, width ÷ height 0.4–2.5.
- All pictures of one request together: up to 48 MB.
- When `references` include `first_frame`, `aspect` is not used.

```json
{
  "model": "seedance-2.5-flash",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 5,
    "resolution": "720p"
  }
}
```

### Seedance 2.0 — `seedance-2.0`

Video, from 134 credits. Modes: `text_to_video`, `image_to_video`, `frames`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true` | `true` |
| `aspect` | `16:9`, `9:16` | `16:9` |
| `durationS` | `4`, `5`, `10` | `5` |
| `resolution` | `480p`, `720p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 | `frames` |
| `last_frame` | image | 1 | `frames` |
| `reference` | image | 9 | `image_reference` |

References of different input sets cannot be sent together.

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 300 px, longest side at most 6,000 px, width ÷ height 0.4–2.5.
- All pictures of one request together: up to 48 MB.
- When `references` include `first_frame`, `aspect` is not used.

```json
{
  "model": "seedance-2.0",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 5,
    "resolution": "720p"
  }
}
```

### Seedance 2.0 Fast — `seedance-2.0-fast`

Video, from 82 credits. Modes: `text_to_video`, `image_to_video`, `frames`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true`, `false` | `true` |
| `aspect` | `16:9`, `9:16`, `1:1` | `16:9` |
| `durationS` | `4`, `5`, `6`, `7`, `8`, `9`, `10` | `5` |
| `resolution` | `480p`, `720p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 | `frames` |
| `last_frame` | image | 1 | `frames` |
| `reference` | image | 9 | `image_reference` |

References of different input sets cannot be sent together.

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 300 px, longest side at most 6,000 px, width ÷ height 0.4–2.5.
- All pictures of one request together: up to 48 MB.
- When `references` include `first_frame`, `aspect` is not used.

```json
{
  "model": "seedance-2.0-fast",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 5,
    "resolution": "720p"
  }
}
```

### Seedance 2.0 Mini — `seedance-2.0-mini`

Video, from 56 credits. Modes: `text_to_video`, `image_to_video`, `frames`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `audio` | `true`, `false` | `true` |
| `aspect` | `16:9`, `9:16`, `1:1` | `16:9` |
| `durationS` | `4`, `5`, `6`, `7`, `8`, `9`, `10` | `5` |
| `resolution` | `480p`, `720p` | `720p` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `first_frame` | image | 1 | `frames` |
| `last_frame` | image | 1 | `frames` |
| `reference` | image | 9 | `image_reference` |

References of different input sets cannot be sent together.

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 300 px, longest side at most 6,000 px, width ÷ height 0.4–2.5.
- All pictures of one request together: up to 48 MB.
- When `references` include `first_frame`, `aspect` is not used.

```json
{
  "model": "seedance-2.0-mini",
  "prompt": {
    "positive": "A paper boat drifting down a rainy street at dusk"
  },
  "output": {
    "audio": true,
    "aspect": "16:9",
    "durationS": 5,
    "resolution": "720p"
  }
}
```

### Seedream 4.5 — `seedream-4.5`

Picture, from 22 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `4:3`, `3:4`, `16:9`, `9:16`, `3:2`, `2:3`, `21:9` | `1:1` |
| `resolution` | `2k`, `4k` | `2k` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 14 |  |

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 15 px, width ÷ height 0.0625–16.

```json
{
  "model": "seedream-4.5",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "resolution": "2k"
  }
}
```

### Seedream 5.0 Lite — `seedream-5.0-lite`

Picture, from 10 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `4:3`, `3:4`, `16:9`, `9:16`, `3:2`, `2:3`, `21:9` | `1:1` |
| `resolution` | `2k`, `3k`, `4k` | `2k` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 14 |  |

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 15 px, width ÷ height 0.0625–16.

```json
{
  "model": "seedream-5.0-lite",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "resolution": "2k"
  }
}
```

### Seedream 5.0 Pro — `seedream-5.0-pro`

Picture, from 14 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `16:9`, `9:16` | `1:1` |
| `resolution` | `1k`, `2k` | `2k` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 10 |  |

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 15 px, width ÷ height 0.0625–16.

```json
{
  "model": "seedream-5.0-pro",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "resolution": "2k"
  }
}
```

### Seedream 5.5 — `seedream-5.5`

Picture, from 15 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `16:9`, `9:16` | `1:1` |
| `resolution` | `1k`, `2k` | `2k` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 10 |  |

- Pictures: JPEG, PNG, WEBP, up to 30 MB, shortest side at least 15 px, width ÷ height 0.0625–16.

```json
{
  "model": "seedream-5.5",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "resolution": "2k"
  }
}
```

### GPT Image 2.6 Sunburst — `gpt-image-2.6-sunburst`

Picture, from 9 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `3:2`, `2:3` | `1:1` |
| `quality` | `auto`, `low`, `medium`, `high` | `auto` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 16 |  |

- Pictures: JPEG, PNG, WEBP, up to 50 MB.
- Prompt: up to 32,000 characters.

```json
{
  "model": "gpt-image-2.6-sunburst",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "quality": "auto"
  }
}
```

### GPT Image 2.6 Flare — `gpt-image-2.6-flare`

Picture, from 8 credits. Modes: `text_to_image`, `references`.

| `output` key | Values | Default |
| --- | --- | --- |
| `aspect` | `1:1`, `3:2`, `2:3` | `1:1` |
| `quality` | `auto`, `low`, `medium`, `high` | `auto` |

| Reference role | Kind | Up to | Input set |
| --- | --- | --- | --- |
| `reference` | image | 16 |  |

- Pictures: JPEG, PNG, WEBP, up to 50 MB.
- Prompt: up to 32,000 characters.

```json
{
  "model": "gpt-image-2.6-flare",
  "prompt": {
    "positive": "A paper boat on a rainy street, soft evening light"
  },
  "output": {
    "aspect": "1:1",
    "quality": "auto"
  }
}
```

## Error codes

| Code | HTTP | Meaning |
| --- | --- | --- |
| `invalid_api_key` | 401 | The key is unknown on this storefront, was replaced, or its account is disabled. |
| `unauthenticated` | 401 | No key was sent. |
| `api_key_not_allowed` | 403 | This route needs a signed-in session; a key cannot call it. |
| `api_disabled` | 403 | This host serves no API. |
| `invalid_params` | 400 | The body, a query parameter, a path id or a header failed validation. For the body and the query `params.issues` names each field and why; other checks name what failed in `params`. |
| `request_too_large` | 413 | The JSON body is over 100 KB. |
| `rate_limited` | 429 | Too many requests a minute for this account. Retry after a pause. |
| `internal_error` | 500 | Our fault. Retry later; a submit with an `Idempotency-Key` is safe to retry. |
| `model_not_found` | 404 | This storefront lists no model with this key. |
| `model_unavailable` | 503 | The model is under maintenance or cannot be served right now. Nothing is charged. |
| `maintenance` | 503 | New generations are paused for maintenance. Nothing is charged. |
| `param_unsupported` | 400 | An `output` key the model does not take. `params.param` names it. |
| `param_value_unsupported` | 400 | An `output` value outside the model's list. `params.param` names the key. |
| `mode_unsupported` | 400 | The references sent make a mode the model does not offer. `params.allowed` lists its modes. |
| `prompt_too_long` | 400 | The prompt is over the model's limit: `params.max` characters or `params.maxTokens` tokens. |
| `negative_prompt_too_long` | 400 | The negative prompt is over `params.max` characters. |
| `reference_source_required` | 400 | A reference names neither an `uploadId` nor an `assetId`. `params.role` names the slot. |
| `reference_not_found` | 400 | An `uploadId` or `assetId` that is not yours or no longer exists. `params.role` names the slot. |
| `reference_role_unsupported` | 400 | The model takes no reference in this role. |
| `references_mixed` | 400 | These roles belong to different input sets of the model and cannot be sent together. |
| `too_many_references` | 400 | More references than the role or the model takes: `params.max`. |
| `last_frame_needs_first` | 400 | A `last_frame` needs a `first_frame`. |
| `reference_kind_mismatch` | 400 | A file of another kind than the role takes: `params.expected` is `image`, `video` or `audio`. |
| `reference_format_unsupported` | 400 | The file's format is not one the model takes: `params.accepted`. |
| `reference_too_large` | 400 | The file is over the model's size limit: `params.maxBytes`. |
| `reference_too_small` | 400 | The picture's shortest side is under `params.minPx`. |
| `reference_dimensions_unsupported` | 400 | The picture's longest side is over `params.maxPx`. |
| `reference_aspect_unsupported` | 400 | The picture's width ÷ height is outside `params.min` – `params.max`. |
| `reference_too_long` | 400 | The clip is longer than `params.maxSeconds`. |
| `references_too_long` | 400 | The clips together are longer than the model takes in one request: `params.maxSeconds`. |
| `reference_too_short` | 400 | The clip is shorter than `params.minSeconds`. |
| `reference_rejected` | 400 | A motion clip whose length could not be read: the job's length and price come from it. `params.role` names the slot. |
| `references_too_large` | 400 | The pictures, or the sounds, together are over what the model takes in one request: `params.maxBytes`. |
| `insufficient_credits` | 400 | The balance is under the quote: `params.required`, `params.balance`. Buy credits on the storefront. |
| `too_many_jobs` | 429 | Too many submits this minute for this account. |
| `too_many_in_flight` | 429 | Too many jobs queued or running at once: `params.max`. Submit when one finishes. |
| `too_many_refusals` | 429 | Several prompts were refused by the model's content policy in the last hour; submits pause for a while. |
| `idempotency_in_progress` | 409 | A submit with this `Idempotency-Key` is still running. Retry in a few seconds. |
| `idempotency_mismatch` | 409 | This `Idempotency-Key` was used for a different body. Use a new key for a new job. |
| `job_not_found` | 404 | No job of yours has this id, or it was deleted. |
| `job_in_flight` | 400 | A job still queued or running cannot be deleted. Cancel it first. |
| `file_required` | 400 | No file was sent. The picture goes in the `file` field; a part under any other name is `invalid_params`. |
| `file_too_large` | 413 | A picture over the upload ceiling (413), or a clip or a sound over it when its upload starts (400): `params.maxBytes`. |
| `unsupported_format` | 400 | Not a JPEG, PNG or WebP picture, an MP4 or MOV clip, or an MP3 or WAV sound: `params.accepted`. |
| `too_many_uploads` | 429 | Too many uploads at once, for this account or on the server: retry after `params.retryAfterS`. |
| `upload_not_found` | 404 | No upload of yours has this id, or its session expired. |
| `url_not_allowed` | 400 | The `upload_file` tool takes only an `https://` address on the default port, with no sign-in in it, that leads to the public internet, redirects included. |
| `url_unreachable` | 400 | The `upload_file` tool could not read the address: no such host, no answer, or an answer that is not the file. |
