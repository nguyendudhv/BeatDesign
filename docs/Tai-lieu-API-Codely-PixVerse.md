# Tài liệu API Codely PixVerse

Một API cho Chat, Tìm kiếm web, Ảnh, Giọng nói và Video, phần lớn theo chuẩn OpenAI.

> Biên soạn từ trang https://superup.codelypixverse.com/guide. Giá và danh sách model có thể thay đổi, hãy đối chiếu với trang gốc.

## Mục lục
1. [Bắt đầu](#1-bắt-đầu)
2. [Kết nối công cụ](#2-kết-nối-công-cụ)
3. [Chat Completion](#3-chat-completion)
4. [Web Search](#4-web-search)
5. [Tạo ảnh](#5-tạo-ảnh)
6. [Text to Speech](#6-text-to-speech)
7. [Nhân bản giọng nói](#7-nhân-bản-giọng-nói)
8. [Tạo video](#8-tạo-video)
9. [Tác vụ bất đồng bộ](#9-tác-vụ-bất-đồng-bộ)
10. [Mã lỗi](#10-mã-lỗi)
11. [Dùng SDK](#11-dùng-sdk)
12. [Khuyến nghị](#12-khuyến-nghị)

---

## 1. Bắt đầu

| Mục | Giá trị |
|---|---|
| Base URL | `https://superup.codelypixverse.com/v1` |
| Xác thực | `Authorization: Bearer sk-YOUR-API-KEY` |
| Kiểu nội dung | `Content-Type: application/json` |

**Lấy API key:** Dashboard → API Tokens → Create New Token. Key bắt đầu bằng `sk-` và chỉ hiển thị một lần.

**Kiểm tra key** (HTTP 200 là hợp lệ):

```bash
export API_KEY="sk-YOUR-API-KEY"
curl https://superup.codelypixverse.com/v1/models -H "Authorization: Bearer $API_KEY"
```

Các ví dụ cURL bên dưới đều dùng biến `$API_KEY` này.

---

## 2. Kết nối công cụ

> Các lệnh cài tải script từ máy chủ và chạy ngay. Nên tải về đọc trước khi chạy.

### Codex CLI

```bash
# macOS / Linux
bash <(curl -fsSL https://superup.codelypixverse.com/i) <API_KEY>
```
```powershell
# Windows PowerShell
$env:CODELYPIXVERSE_API_KEY="<API_KEY>"; irm "https://superup.codelypixverse.com/i?platform=win" | iex
```

Model mặc định là `gpt-5.5`. Đổi bằng biến `CODELYPIXVERSE_MODEL_NAME`.

### Claude Code

```bash
# macOS / Linux
CODELYPIXVERSE_MODEL_NAME=claude-opus-4-8 bash <(curl -fsSL https://superup.codelypixverse.com/ic) <API_KEY>
```
```powershell
# Windows PowerShell
$env:CODELYPIXVERSE_API_KEY="<API_KEY>"; $env:CODELYPIXVERSE_MODEL_NAME="claude-opus-4-8"; irm "https://superup.codelypixverse.com/ic?platform=win" | iex
```

Cấu hình thủ công:

```bash
export ANTHROPIC_BASE_URL="https://superup.codelypixverse.com"
export ANTHROPIC_AUTH_TOKEN="<API_KEY>"
export ANTHROPIC_MODEL="claude-opus-4-8"
export ANTHROPIC_SMALL_FAST_MODEL="claude-opus-4-8"
```

### Claude Desktop

Thoát hẳn ứng dụng trước khi chạy.

```bash
# macOS
curl -fsSL https://superup.codelypixverse.com/claude-desktop.sh | sh
```
```powershell
# Windows PowerShell
Set-ExecutionPolicy Bypass -Scope Process -Force; irm https://superup.codelypixverse.com/claude-desktop.ps1 | iex
```

### Cursor

**Tự động** (macOS, Linux, Git Bash):

```bash
curl -fsSL https://superup.codelypixverse.com/cursor.sh | CODELY_BASE_URL=https://superup.codelypixverse.com/v1 CODELY_MODELS="gpt-5.5,claude-sonnet-4-6" sh
```

**Thủ công:** Settings → Models → nhập key vào *OpenAI API Key*, bật *Override OpenAI Base URL* với `https://superup.codelypixverse.com/v1`, rồi thêm model. Tính năng Tab autocomplete không đi qua gateway.

### Ứng dụng khác (Cherry Studio, ChatBox, LibreChat, Jan…)

| Chuẩn | Base URL | Endpoint |
|---|---|---|
| Anthropic | `https://superup.codelypixverse.com` | `/v1/messages` |
| OpenAI Chat | `https://superup.codelypixverse.com/v1` | `/v1/chat/completions` |
| OpenAI Responses | `https://superup.codelypixverse.com/v1` | `/v1/responses` |

> Model Claude **không** chạy qua `/v1/responses`.

---

## 3. Chat Completion

`POST /v1/chat/completions`

Model được liệt kê ở mục Chat: `gemini-3.1-pro` (văn bản và ảnh đầu vào). Phần cấu hình công cụ còn nhắc `gpt-5.5`, `gpt-5.5-xhigh`, `claude-opus-4-7`, `claude-sonnet-4-6`, `claude-haiku-4-5`, `deepseek-chat`; model dùng được tùy gói của bạn.

| Tham số | Kiểu | Mô tả |
|---|---|---|
| `model` | string | Tên model |
| `messages` | array | Danh sách tin nhắn (`role`, `content`) |
| `max_tokens` | integer | Giới hạn độ dài trả lời |
| `stream` | boolean | `true` để nhận từng phần qua SSE |

```bash
curl https://superup.codelypixverse.com/v1/chat/completions \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"gemini-3.1-pro","messages":[{"role":"user","content":"Xin chào"}],"max_tokens":500}'
```

Phản hồi theo cấu trúc OpenAI: nội dung ở `choices[0].message.content`, lượng token ở `usage`.

**Gửi kèm ảnh:** `content` là một mảng.

```json
[
  {"type": "text", "text": "Mô tả ảnh này"},
  {"type": "image_url", "image_url": {"url": "https://example.com/img.jpg"}}
]
```

---

## 4. Web Search

`POST /v1/search`

- Chỉ nhận body JSON, tối đa 64 KiB.
- Xác thực bằng `Authorization: Bearer`, `mj-api-secret`, hoặc `openai-insecure-api-key.sk-…` trong `Sec-WebSocket-Protocol`. Không nhận `x-api-key`, cookie hay key trên URL.
- Trường lạ, sai kiểu, hoặc có trường `model` sẽ bị trả 400. Riêng `api_key` trong body được bỏ qua.

**Giá:** 1 credit = 0,010 USD (khoảng 260đ). `basic`, `fast`, `ultra-fast` tốn 1 credit; `advanced` hoặc `auto_parameters=true` tối đa 2 credit. Hệ thống giữ trước 2 credit, nên ví cần ít nhất 2 credit.

### Tham số

| Tham số | Kiểu | Giá trị / mặc định |
|---|---|---|
| `query` (bắt buộc) | string | 1–10.000 byte UTF-8 |
| `search_depth` | string | `basic` (mặc định), `fast`, `ultra-fast`, `advanced` |
| `chunks_per_source` | integer | 1–3 |
| `max_results` | integer | 0–20 |
| `topic` | string | `general` (mặc định), `news`, `finance` |
| `time_range` | string | `day`, `week`, `month`, `year`, `d`, `w`, `m`, `y` |
| `start_date`, `end_date` | string | `YYYY-MM-DD` |
| `max_age_hours` | integer | -1 đến 720 |
| `include_answer` | bool/string | `true`, `false`, `basic`, `advanced` |
| `include_domains` | string[] | tối đa 300 |
| `exclude_domains` | string[] | tối đa 150 |
| `include_domains_mode` | string | `restrict` (mặc định), `prefer` |
| `country`, `language` | string | theo danh sách được công bố |
| `include_raw_content` | bool/string | `false` (mặc định), `true`, `markdown`, `text` |
| `include_published_date`, `filter_by_published_date`, `filter_by_language`, `auto_parameters`, `exact_match`, `safe_search`, `include_usage` | boolean | `true`/`false` |
| `include_images`, `include_image_descriptions`, `include_favicon` | boolean | mặc định `false` |

**Ràng buộc:**
- `include_domains_mode` cần `include_domains` khác rỗng.
- `filter_by_language=true` cần `language`.
- `include_image_descriptions=true` cần `include_images=true`.
- `safe_search=true` chỉ dùng với `basic` hoặc `advanced`.
- `chunks_per_source` không dùng với `ultra-fast`.
- `country` chỉ dùng khi `topic` là `general` hoặc bỏ trống.

```bash
curl https://superup.codelypixverse.com/v1/search \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"query":"Codely","include_usage":true}'
```

Phản hồi:

```json
{
  "query": "Codely",
  "follow_up_questions": null,
  "results": [{"title": "…", "url": "https://…", "content": "…", "score": 0.9}],
  "response_time": 0.42,
  "request_id": "gw_…",
  "usage": {"credits": 1}
}
```

Tùy tham số, phản hồi có thêm `answer`, `auto_parameters`, `images`, `results[].published_date`, `raw_content`, `favicon`.

### Lỗi Web Search

Dạng `{"error":{"type":"search_error","code":"…","message":"…","request_id":"…"}}`

| HTTP | code | Nguyên nhân |
|---|---|---|
| 400 | `invalid_request` | Tham số sai |
| 401 | `invalid_api_key` | Thiếu hoặc sai key |
| 403 | `forbidden` | Token, IP hoặc model không được phép |
| 403 | `insufficient_quota` | Ví dưới 2 credit |
| 413 | `request_too_large` | Body quá 64 KiB |
| 415 | `unsupported_media_type` | Không phải JSON |
| 429 | `rate_limited` | Quá giới hạn, xem `Retry-After` nếu có |
| 500 | `search_internal_error` | Lỗi nội bộ |
| 502 | `search_upstream_protocol_error`, `search_upstream_transport_error` | Lỗi dịch vụ tìm kiếm |
| 503 | `search_capacity_unavailable` | Tạm không khả dụng |
| 504 | `search_timeout` | Hết thời gian chờ |

Khi lỗi từ phía dịch vụ, phần credit giữ trước được hoàn lại.

---

## 5. Tạo ảnh

`POST /v1/images/generations`

### Model

| Model | Thời gian | Ghi chú |
|---|---|---|
| `nano-banana-fast` | 8–15s | Nhanh nhất |
| `nano-banana` | 15–30s | Cơ bản |
| `nano-banana-2`, `nano-banana-2-cl` | 20–40s | Thế hệ 2 |
| `nano-banana-2-4k-cl` | 40–80s | 4K |
| `nano-banana-pro`, `-pro-cl` | 30–60s | Pro |
| `nano-banana-pro-vip` | 30–60s | Hàng đợi ưu tiên |
| `nano-banana-pro-4k-vip` | 60–120s | 4K cao cấp |
| `gpt-image-2` | 30–180s | Tối đa 1024×1024, khoảng 0,04 USD/ảnh |
| `gpt-image-2-vip` | 30–180s | Tới 4K: cạnh ≤ 3840px, bội số 16, tỉ lệ ≤ 3:1 |
| `gm-nano-banana-pro`, `gm-nano-banana-2`, `gm-imagen-4` | — | Dòng GeminiGen |

### Tham số

| Tham số | Kiểu | Mô tả |
|---|---|---|
| `model` (bắt buộc) | string | Tên model |
| `prompt` (bắt buộc) | string | Mô tả ảnh |
| `size` | string | Pixel hoặc tỉ lệ; mặc định `1024x1024` |
| `quality` | string | `low`, `medium`, `high`, `auto` (mặc định); chủ yếu cho `gpt-image-2` |
| `n` | integer | Chỉ hỗ trợ 1 |
| `extra_body.urls` | string[] | Ảnh tham chiếu (URL hoặc base64) |

**Tỉ lệ dòng nano-banana:** 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 5:4, 4:5, 21:9. Riêng `nano-banana-2` thêm 1:4, 4:1, 1:8, 8:1.

> Đặt kích thước lớn (như 2048x2048) cho model khoảng 1K sẽ bị lỗi 400. Hãy dùng biến thể 4K.

### Ví dụ

```bash
curl https://superup.codelypixverse.com/v1/images/generations \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"nano-banana-fast","prompt":"Hoàng hôn trên biển","size":"16:9"}'
```

```json
{"created": 1779000000, "data": [{"url": "https://superup.codelypixverse.com/v1/media/task_xxx"}]}
```

Ảnh tham chiếu:

```json
{
  "model": "nano-banana-fast",
  "prompt": "Cùng nhân vật, bối cảnh trong rừng",
  "extra_body": {"urls": ["https://example.com/ref.jpg"]}
}
```

---

## 6. Text to Speech

`POST /v1/audio/speech` — trả về **file âm thanh nhị phân**, không phải JSON.

Model: `qwen-audio-3.0-tts-plus`. Giá: 750.000đ / 1 triệu ký tự.

| Tham số | Mô tả |
|---|---|
| `model` (bắt buộc) | `qwen-audio-3.0-tts-plus` |
| `input` (bắt buộc) | Văn bản cần đọc, không rỗng |
| `voice` | Mặc định `longanlingxin` |
| `response_format` | `mp3` (mặc định), `wav`, `opus`, `pcm` |
| `speed` | 0.5–2.0 |
| `instructions` | Chỉ dẫn cách đọc |
| `stream_format` | Chỉ nhận `audio` |

### Giọng đọc

| Giọng | Mô tả | Tên OpenAI tương ứng |
|---|---|---|
| `longanlingxin` | Nữ, ấm áp | alloy, coral, nova, sage, shimmer, marin |
| `longanlufeng` | Nam, tươi sáng | ash, ballad, echo, fable, onyx, verse, cedar |

Ngoài ra có hơn 500 giọng dạng `qwen-audio-3.0-tts-plus-<hậu tố>`.

> Các giọng có sẵn chỉ hỗ trợ tiếng Trung phổ thông và/hoặc tiếng Anh. Tiếng Việt chưa được hỗ trợ chính thức.

Có thể chèn thẻ cảm xúc như `[excited]`, `[sad]`, `[laughing]` vào `input`.

```bash
curl https://superup.codelypixverse.com/v1/audio/speech \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"qwen-audio-3.0-tts-plus","input":"Hello! Welcome to Codely.","voice":"alloy"}' \
  --output speech.mp3
```

**Định dạng:** `mp3` (audio/mpeg), `wav` (24 kHz), `opus` (audio/ogg), `pcm` (16-bit mono 24 kHz, không header).

**Cách tính ký tự:** chữ Hán, kanji, hanja tính 2; ký tự khác tính 1; khoảng trắng đầu/cuối không tính; thẻ cảm xúc có tính. Lỗi 400 không bị trừ tiền.

---

## 7. Nhân bản giọng nói

> Chỉ tải lên giọng của chính bạn hoặc giọng bạn được phép sử dụng hợp pháp. `consent=true` là cam kết của bạn.

| Phương thức | Endpoint | Chức năng |
|---|---|---|
| POST | `/v1/audio/voices` | Tạo giọng |
| GET | `/v1/audio/voices` | Danh sách giọng |
| GET | `/v1/audio/voices/{voice_id}` | Chi tiết giọng |
| DELETE | `/v1/audio/voices/{voice_id}` | Xóa giọng |

### Tạo giọng (`multipart/form-data`)

| Trường | Bắt buộc | Ghi chú |
|---|---|---|
| `name` | Có | 1–64 ký tự |
| `consent` | Có | `true` |
| `audio_sample` | Có | WAV PCM16 hoặc MP3, tối đa 10 MiB |
| `language` | Không | `vi` hoặc `en` |
| `model` | Không | Mặc định `qwen-audio-3.0-tts-plus` |

```bash
curl https://superup.codelypixverse.com/v1/audio/voices \
  -H "Authorization: Bearer $API_KEY" \
  -F 'name=Giọng của tôi' -F 'consent=true' -F 'language=vi' \
  -F 'audio_sample=@sample.wav;type=audio/wav'
```

Phản hồi 202 với trạng thái `processing`, thường mất 5–14 giây. Đặt timeout tối thiểu 20 giây. Nếu bị timeout, **không POST lại**; hãy GET để kiểm tra, cách nhau ít nhất 5 giây.

### Đọc bằng giọng đã tạo

```bash
curl https://superup.codelypixverse.com/v1/audio/speech \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"qwen-audio-3.0-tts-plus","input":"Xin chào","voice":{"id":"voice_xxx"}}' \
  --output voice.mp3
```

### Hạn mức mặc định

5 giọng mỗi người dùng; 500 giọng toàn hệ thống; 20 lượt tạo mỗi ngày (UTC). Tạo giọng miễn phí, đọc văn bản tính phí. Lượt đã nhận không được hoàn.

### Lỗi

| HTTP | code | Xử lý |
|---|---|---|
| 400 | `invalid_request`, `invalid_voice`, `invalid_audio_sample`, `invalid_language` | Kiểm tra tham số và file |
| 403 | `voice_clone_disabled` | Liên hệ quản trị |
| 404 | `voice_not_found` | Kiểm tra ID |
| 409 | `voice_processing`, `voice_not_ready`, `voice_failed`, `voice_limit_reached`, `voice_capacity_full` | GET để kiểm tra, không tạo lại |
| 429 | `daily_voice_limit_reached` | Chờ sang ngày UTC mới |
| 502 | `voice_upstream_error`, `upstream_error` | GET lại sau vài phút |
| 503 | `voice_clone_unavailable`, `voice_channel_unavailable` | Thử lại sau hoặc liên hệ quản trị |

---

## 8. Tạo video

`POST /v1/video/generations`

| Model | Chế độ | Giá | Thời lượng |
|---|---|---|---|
| `gm-veo-3.1`, `-fast`, `-lite`, `gm-veo-2` | Bất đồng bộ | Theo giây | 4/6/8s |
| `kling-video-3-0` | Bất đồng bộ | 0,50 USD/video | 3–15s |
| `grok-video` | Đồng bộ | 0,30 USD/video | 6/10s |
| `seedance-video` | Bất đồng bộ | 0,80 USD/video | 4–15s |

### 8.1 Veo

| Tham số | Mô tả |
|---|---|
| `model`, `prompt` | Bắt buộc |
| `seconds` | `"4"`, `"6"`, `"8"` (mặc định 8) |
| `size` | `1280x720` (mặc định), `1920x1080`; Veo 2 chỉ 720p |
| `aspect_ratio` | `16:9` (mặc định), `9:16` |
| `mode_image` | `frame` |
| `ref_images` | 1–2 URL: khung đầu, khung cuối |

`gm-veo-2` không có âm thanh. Thời gian tạo khoảng 1–4 phút.

```bash
# 1. Gửi yêu cầu
curl https://superup.codelypixverse.com/v1/video/generations \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"model":"gm-veo-3.1","prompt":"Sóng biển lúc hoàng hôn","seconds":"8","size":"1280x720"}'
# → {"task_id":"task_xxx","status":"queued"}

# 2. Hỏi trạng thái mỗi 5–10 giây
curl https://superup.codelypixverse.com/v1/video/generations/task_xxx \
  -H "Authorization: Bearer $API_KEY"
# data.status: NOT_START | IN_PROGRESS | SUCCESS | FAILURE

# 3. Tải video
curl -L https://superup.codelypixverse.com/v1/videos/task_xxx/content \
  -H "Authorization: Bearer $API_KEY" -o video.mp4
```

### 8.2 Kling 3.0

- `prompt`: ít nhất 10 ký tự.
- `seconds`: chuỗi `"3"`–`"15"`, mặc định `"5"`.
- `aspect_ratio`: `16:9` (mặc định), `9:16`, `1:1`.
- Cố định 720p; không dùng `size`, `ref_images`, `mode_image`.
- Thời gian tạo khoảng 2–3 phút. Hỏi trạng thái và tải như Veo.

```json
{"model": "kling-video-3-0", "prompt": "Một chú mèo cam đi trong vườn", "seconds": "5", "aspect_ratio": "16:9"}
```

### 8.3 Grok

Trả URL video ngay trong phản hồi, không có `task_id`.

- `size`: `720x1280`, `1280x720`, `1024x1792`, `1792x1024`.
- `extra_body.seconds`: `"6"` (mặc định) hoặc `"10"`.
- `extra_body.image_url`: một URL ảnh công khai, trỏ thẳng tới file ảnh (không dùng link chia sẻ Drive/Dropbox).

```json
{
  "model": "grok-video",
  "prompt": "Bay qua thành phố neon",
  "size": "1280x720",
  "extra_body": {"seconds": "6", "image_url": "https://example.com/img.jpg"}
}
```

Phản hồi: `{"data":[{"url":"https://superup.codelypixverse.com/v1/media/<id>"}]}`

### 8.4 Seedance

- `seconds`: chuỗi `"4"`–`"15"`, mặc định `"5"`.
- `aspect_ratio`: `16:9` (mặc định), `9:16`, `1:1`, `3:4`, `4:3`, `21:9`.
- `ref_images` (tối đa 4), `ref_videos` (1), `ref_audios` (1).
- Không dùng `size`, `mode`. Thời gian tạo khoảng 3–5 phút.

```json
{"model": "seedance-video", "prompt": "Vũ công trong thành phố neon", "seconds": "8", "aspect_ratio": "16:9"}
```

Yêu cầu sai tham số ở Kling, Grok, Seedance trả HTTP 400 và không bị trừ tiền.

---

## 9. Tác vụ bất đồng bộ

Thêm header `X-Async: true` để nhận `task_id` ngay. Trang gốc ghi hiện chỉ áp dụng cho `grok-video`.

Gọi đồng bộ quá khoảng 100 giây có thể bị HTTP 524; tác vụ chuyển `expired` và được hoàn quota.

| Phương thức | Endpoint | Chức năng | Cần key |
|---|---|---|---|
| POST | `/v1/images/generations` + `X-Async: true` | Gửi tác vụ (202) | Có |
| GET | `/v1/images/tasks/{task_id}` | Xem trạng thái | Có |
| DELETE | `/v1/images/tasks/{task_id}` | Hủy (chỉ khi `queued`) | Có |
| GET | `/v1/media/{task_id}` | Tải kết quả | Không |

```bash
curl https://superup.codelypixverse.com/v1/images/generations \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" -H "X-Async: true" \
  -d '{"model":"grok-video","prompt":"Thuyền buồm đỏ trên mặt nước lặng"}'
```

**Trạng thái:** `queued`, `processing`, `completed` (link ở `data[0].url`), `failed`, `expired`, `cancelled`.

**Quyền:** thiếu key → 401; key tài khoản khác → 403; hủy tác vụ đang chạy → 409 `INVALID_STATE`.

> Ai có link `/v1/media/...` đều tải được. Không chia sẻ link nếu nội dung riêng tư.

---

## 10. Mã lỗi

| HTTP | Loại | Nguyên nhân | Xử lý |
|---|---|---|---|
| 400 | `invalid_request` | Tham số sai, ví dụ `seconds` là số | Sửa request |
| 401 | `authentication_error` | Key sai | Kiểm tra header |
| 402 / 429 | `throttling_error` | Hết quota | Nạp thêm |
| 408 | `timeout` | Tạo quá lâu | Thử lại hoặc đổi model |
| 422 | `unprocessable_entity` | Vi phạm chính sách nội dung | Sửa prompt |
| 502 | `bad_gateway` | Lỗi mạng phía dịch vụ | Thử lại sau vài giây |
| 5xx | `internal` | Lỗi máy chủ | Liên hệ quản trị |

---

## 11. Dùng SDK

### Python (`pip install openai`)

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["API_KEY"],
    base_url="https://superup.codelypixverse.com/v1",
)

chat = client.chat.completions.create(
    model="gemini-3.1-pro",
    messages=[{"role": "user", "content": "Xin chào"}],
)
print(chat.choices[0].message.content)

img = client.images.generate(
    model="nano-banana-fast",
    prompt="Chú chó corgi trên bãi cỏ",
    size="1024x1024",
    # extra_body={"urls": ["https://example.com/ref.jpg"]},
)
print(img.data[0].url)
```

### Node.js (`npm install openai`)

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.API_KEY,
  baseURL: "https://superup.codelypixverse.com/v1",
});

const chat = await client.chat.completions.create({
  model: "gemini-3.1-pro",
  messages: [{ role: "user", content: "Xin chào" }],
});
console.log(chat.choices[0].message.content);

const img = await client.images.generate({
  model: "nano-banana-fast",
  prompt: "Chú chó corgi trên bãi cỏ",
  size: "1024x1024",
});
console.log(img.data[0].url);
```

---

## 12. Khuyến nghị

- Giữ API key ở phía máy chủ, dùng biến môi trường.
- Cần phản hồi nhanh: `nano-banana-fast`. Cần 4K: `nano-banana-pro-4k-vip`.
- Dùng lại một instance SDK cho nhiều request.
- Lỗi 502: thử lại với thời gian chờ tăng dần. Lỗi 402, 422, 429 do quota hoặc nội dung: không thử lại liên tục (Web Search 429 thì chờ theo `Retry-After`).
