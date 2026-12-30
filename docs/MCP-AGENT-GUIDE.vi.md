# Hướng dẫn dùng BeatDesign MCP cho Agent (Claude Code, Codex, Cursor, …)

Tài liệu này dành cho Agent điều khiển BeatDesign qua MCP, và cho người cài đặt kết nối.
Đây là hướng dẫn thao tác. Phần mô tả hệ thống nằm ở [MCP.md](MCP.md), kiến trúc ở
[ARCHITECTURE.md](ARCHITECTURE.md).

BeatDesign MCP cung cấp **38 tool** dùng chung Project, Asset, Canvas, Timeline và SQLite
với giao diện trình duyệt. Thay đổi của Agent hiện ra trên giao diện, và ngược lại.
Gói npm v0.2.5 đã phát hành chỉ có 30 tool, nên một số tool dưới đây không có trong đó.

---

## 0. Quy tắc bắt buộc

Đọc phần này trước khi gọi bất kỳ tool ghi nào. Phần lớn là những chỗ dễ sai mà không
có thông báo lỗi.

1. **Luôn kiểm tra trường `ok`.** Lệnh Canvas, Editor, tổ chức và cài đặt khi thất bại
   vẫn trả về kết quả MCP bình thường (`isError` không bật), dạng
   `{"ok": false, "code": "...", "message": "..."}`.
2. **Luôn truyền `projectId`.** Qua HTTP, server không giữ trạng thái giữa các lần gọi:
   `bdesign_project_target` và `bdesign_project_create` không ghi nhớ Project cho lần gọi
   sau. Chỉ kết nối stdio mới ghi nhớ.
3. **Mỗi ý định ghi dùng một `commandId` mới và duy nhất**, kể cả giữa các phiên làm việc
   (gắn hậu tố ngẫu nhiên hoặc thời gian).
   - Chỉ dùng lại khi gửi lại **đúng nguyên** yêu cầu cũ vì không biết nó đã tới chưa.
   - Dùng lại `commandId` cho nội dung khác (thao tác Canvas/Editor cơ bản): server trả
     kết quả cũ với `ok: true` và **không áp dụng gì**.
   - Không truyền `idempotencyKey` mà thiếu `commandId`: lần gửi lại sẽ bị từ chối.
4. **`upsert_card` thay toàn bộ card**, không phải vá một phần. Trường bạn bỏ trống sẽ về
   mặc định (ví dụ `prompt` thành rỗng). Đọc card hiện tại, sửa, rồi gửi lại đầy đủ.
   Tên trường gõ sai **trên card** (ví dụ `refrenceCardIds`) bị bỏ qua mà vẫn `ok: true`.
5. **`expectedRevision` không chặn ghi đè** đối với thao tác Canvas/Editor cơ bản: khi lệch
   phiên bản, server tự áp lại lên bản mới nhất (tối đa 3 lần thử). Hãy đọc trạng thái ngay
   trước khi ghi, để không đè lên chỉnh sửa người dùng vừa làm.
6. **Kiểm tra `changedIds` sau khi ghi.** ID không tồn tại bị bỏ qua lặng lẽ ở
   `remove_card`, `move_card`, `place_card` và `set_references`. Riêng `set_card_schedule`
   báo lỗi khi ID không tồn tại.
7. **`bdesign_generation_submit` tốn tiền thật.** Genway tính phí khi nhận job. Chỉ gọi khi
   người dùng đã đồng ý đúng lần tạo đó. Không tự gửi lại khi lỗi.
8. **Chỉ báo "đã mở trình duyệt" khi bạn thật sự mở được.** Nếu không, đưa `workspaceUrl`
   cho người dùng.

Ngoài ra: không ghi trực tiếp vào SQLite hay thư mục `data/`, và không xin người dùng dán
API key vào khung chat.

---

## 1. Kết nối

### 1.1. Chuẩn bị

Cần Node.js ≥ 22 và pnpm ≥ 10. Trích khung hình và render qua MCP cần thêm `ffmpeg` và
`ffprobe`.

```bash
pnpm install
pnpm db:push
pnpm dev        # giao diện xem kết quả: http://127.0.0.1:3020
```

**Render có phụ đề cần `ffmpeg` có filter `drawtext`.** Kiểm tra bằng
`ffmpeg -filters | grep drawtext`; không có dòng nào nghĩa là thiếu. Bản `ffmpeg` của Homebrew
có thể thiếu filter này. Trên macOS, cài bản đầy đủ rồi trỏ BeatDesign vào đó:

```bash
brew install ffmpeg-full
# khai báo cho server MCP (claude mcp add: -e KEY=VALUE, codex mcp add: --env KEY=VALUE)
BEATDESIGN_FFMPEG=/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg
BEATDESIGN_FFPROBE=/opt/homebrew/opt/ffmpeg-full/bin/ffprobe
```

Xuất video từ Editor trên trình duyệt không cần `ffmpeg` hệ thống.

Trong các lệnh dưới đây, thay `/ABS/BeatDesign` bằng đường dẫn tuyệt đối tới bản clone.

### 1.2. Chọn kiểu kết nối

| Kiểu | Khi nào dùng | Ghi nhớ Project đã chọn |
| --- | --- | --- |
| **stdio** (khuyên dùng) | Claude Code, Codex, Cursor và hầu hết Agent viết code | Có, trong phiên |
| **HTTP** `http://127.0.0.1:3031/mcp` | QwenWork, Doubao Work, plugin Claude Code trong `integrations/` | **Không** |

### 1.3. Claude Code

Chạy `claude` ngay trong thư mục repo: file [`.mcp.json`](../.mcp.json) đã khai báo sẵn
server `beatdesign`, chỉ cần chấp thuận khi được hỏi.

Dùng từ thư mục khác (đăng ký cho mọi dự án của bạn):

```bash
claude mcp add beatdesign -s user -- \
  "/ABS/BeatDesign/node_modules/.bin/tsx" "/ABS/BeatDesign/scripts/mcp-server.ts"
```

Qua HTTP (chạy `pnpm dev:agent` trước, lệnh này bật cả giao diện lẫn MCP HTTP):

```bash
claude mcp add --transport http beatdesign http://127.0.0.1:3031/mcp
```

Plugin kèm Skill: `claude --plugin-dir integrations/claude-code/beatdesign` và
`pnpm dev:agent`. Plugin dùng HTTP, nên áp dụng quy tắc 2.

Kiểm tra bằng `/mcp`.

### 1.4. Codex

```bash
codex mcp add beatdesign -- \
  "/ABS/BeatDesign/node_modules/.bin/tsx" "/ABS/BeatDesign/scripts/mcp-server.ts"
```

Render video dài có thể vượt thời gian chờ mặc định. Thêm vào `~/.codex/config.toml`:

```toml
[mcp_servers.beatdesign]
command = "/ABS/BeatDesign/node_modules/.bin/tsx"
args = ["/ABS/BeatDesign/scripts/mcp-server.ts"]
tool_timeout_sec = 600
```

Qua HTTP: `codex mcp add beatdesign --url http://127.0.0.1:3031/mcp`.

Plugin kèm Skill: cài plugin cục bộ từ `integrations/codex/beatdesign`
(xem [README](../integrations/codex/beatdesign/README.md)).

Kiểm tra bằng `codex mcp list`.

### 1.5. Agent khác và biến môi trường

Mẫu cấu hình cho Cursor, Windsurf, VS Code, Cline, Gemini CLI, OpenCode, … có trong
[`integrations/`](../integrations/README.md). Trên Windows dùng `node_modules/.bin/tsx.cmd`.

| Biến | Tác dụng |
| --- | --- |
| `BEATDESIGN_DATA_DIR` | Thư mục dữ liệu. **Phải giống nhau** giữa giao diện và MCP, nếu không Agent sẽ ghi vào một workspace khác |
| `BEATDESIGN_FFMPEG`, `BEATDESIGN_FFPROBE` | Đường dẫn tuyệt đối khi ứng dụng không thấy `ffmpeg` trên `PATH` |
| `BEATDESIGN_MCP_HTTP_PORT`, `BEATDESIGN_MCP_HTTP_HOST` | Cổng (mặc định 3031) và host (mặc định `127.0.0.1`) |
| `BEATDESIGN_MCP_TOKEN` | Bật xác thực Bearer cho HTTP; bắt buộc nếu host không phải loopback |

Khi bật token: Claude Code thêm `-H "Authorization: Bearer <token>"`, Codex thêm
`--bearer-token-env-var BEATDESIGN_MCP_TOKEN`.

API key Genway do **người dùng** lưu trong hộp thoại Connections trên giao diện. MCP không có
tool nhập key. Mọi việc khác (import, Canvas, Editor, render) chạy được mà không cần key.

---

## 2. Mô hình dữ liệu

```
Project
├── Assets          ảnh / video / âm thanh thuộc Project
├── Canvas          các card và vị trí của chúng
├── Timeline        track video, overlay, audio, caption → clip → take
└── Organization    thư mục và Element
```

**Loại card trên Canvas** (`kind`):

| `kind` | Ý nghĩa |
| --- | --- |
| `asset` | Tham chiếu một Asset (`assetId` bắt buộc, trừ `type: "timeline"`) |
| `generation` | Cấu hình một lần tạo: model, prompt, thông số, card tham chiếu |
| `output` | Kết quả của một lần tạo; do `bdesign_generation_submit` sinh ra, không tự tạo tay |
| `text` | Ghi chú, kịch bản, nhân vật, storyboard (dùng `upsert_text`) |

Nguyên tắc **asset-first**: tạo media sinh ra Asset. Canvas và Timeline chỉ tham chiếu Asset.
Clip trên Timeline ghim một Asset cụ thể và không tự đổi theo kết quả mới nhất của Canvas.

**Mỗi miền có phiên bản riêng**, tên trường cũng khác nhau:

| Miền | Đọc bằng | Trường phiên bản |
| --- | --- | --- |
| Canvas | `bdesign_canvas_get` | `revision` |
| Timeline | `bdesign_editor_get` | `version` |
| Cài đặt Project | `bdesign_project_get` | `settings.settingsRevision` |
| Tổ chức | `bdesign_organization_get` | `organizationRevision` |
| Template | `bdesign_workflow_template_get` | `revision` |

---

## 3. Quy trình làm việc chuẩn

1. **Định vị**: `bdesign_project_list` khi chưa rõ Project, rồi `bdesign_project_target`
   (lấy luôn link xem và phiên bản Canvas/Timeline).
2. **Đọc**: `bdesign_canvas_get` hoặc `bdesign_editor_get` trước khi sửa.
3. **Ghi tăng dần**: `bdesign_canvas_apply`, `bdesign_editor_edit` với ID ổn định do bạn đặt.
   Mỗi lô thao tác là nguyên tử: một thao tác lỗi thì cả lô không được lưu.
4. **Xác minh**: kiểm tra `ok`, `changedIds`, rồi đọc lại phần vừa sửa.
5. **Bàn giao**: `bdesign_canvas_view` hoặc `bdesign_editor_view`, đưa `workspaceUrl` cho
   người dùng. Giao diện cập nhật thay đổi từ MCP sau khoảng 2 giây.

Kết quả của `canvas_apply` và `editor_edit` chứa cả tài liệu, khá dài. Chỉ tóm tắt cho người
dùng những gì đã đổi.

Một số kết quả handoff có câu hướng dẫn riêng cho trình duyệt trong ứng dụng Codex. Agent
khác chỉ cần dùng `workspaceUrl`.

---

## 4. Công thức theo tác vụ

Các giá trị trong `<...>` là chỗ cần thay bằng dữ liệu thật đọc được từ tool trước đó. Hậu tố
như `-7f3a` minh họa phần ngẫu nhiên của `commandId`; hãy tự sinh giá trị mới.

### 4.1. Tạo và chọn Project

`bdesign_project_create`:

```json
{ "name": "Quảng cáo cà phê" }
```

Kết quả có `projectId` và `workspaceUrl`. Với Project có sẵn:

`bdesign_project_target`:

```json
{ "projectId": "<projectId>", "view": "canvas" }
```

### 4.2. Import file cục bộ

Đường dẫn phải là **tuyệt đối**. Định dạng và giới hạn: ảnh JPEG/PNG/WebP ≤ 50 MB; video
MP4/WebM/MOV ≤ 100 MB; âm thanh MP3/WAV/M4A/AAC/OGG ≤ 15 MB. Import chỉ đưa file vào thư
viện Asset, chưa đặt lên Canvas hay Timeline.

`bdesign_asset_import`:

```json
{ "projectId": "<projectId>", "filePath": "/duong/dan/san-pham.png" }
```

`bdesign_asset_import`:

```json
{ "projectId": "<projectId>", "filePath": "/duong/dan/canh-quay.mp4" }
```

`bdesign_asset_import`:

```json
{ "projectId": "<projectId>", "filePath": "/duong/dan/nhac-nen.wav" }
```

Mỗi kết quả trả về `id`: đó là `assetId` dùng ở các bước sau.

### 4.3. Dựng card trên Canvas

`bdesign_canvas_apply`:

```json
{
  "projectId": "<projectId>",
  "commandId": "canvas-dung-canh-7f3a",
  "operations": [
    {
      "type": "upsert_card",
      "card": {
        "id": "anh-san-pham",
        "kind": "asset",
        "type": "image",
        "name": "Ảnh sản phẩm",
        "assetId": "<imageAssetId>"
      },
      "frame": { "x": 80, "y": 80, "w": 240, "h": 240 }
    },
    {
      "type": "upsert_card",
      "card": {
        "id": "canh-1",
        "kind": "generation",
        "type": "video",
        "name": "Cảnh 1",
        "modelId": "seedance-2",
        "prompt": "Use @Image1 as the first frame. Camera đẩy chậm vào ly cà phê.",
        "referenceCardIds": ["anh-san-pham"],
        "aspectRatio": "16:9",
        "duration": "5s"
      }
    },
    { "type": "place_card", "cardId": "canh-1" },
    {
      "type": "upsert_card",
      "card": {
        "id": "clip-nguon",
        "kind": "asset",
        "type": "video",
        "name": "Cảnh quay gốc",
        "assetId": "<videoAssetId>"
      },
      "frame": { "x": 80, "y": 420, "w": 280, "h": 158 }
    }
  ]
}
```

- Không truyền `url`: server tự suy ra từ `assetId`.
- `place_card` đặt card một lần về bên phải các card tham chiếu. Nó không tự sắp xếp lại về
  sau, nên vị trí người dùng kéo tay được giữ nguyên.
- Card mới nên có `frame` hoặc `place_card`.
- Đổi danh sách tham chiếu bằng `set_references`.
- Khai báo vị trí của node trong video hoàn chỉnh bằng `set_card_schedule`. Lệnh này chỉ đổi
  ba trường, không đụng tới `prompt` hay tham chiếu:

  ```json
  { "type": "set_card_schedule", "cardId": "m01b", "index": 2, "startTime": 10, "endTime": 20 }
  ```

  Thời gian tính bằng giây. Bỏ trống một trường thì giữ nguyên, `null` thì xóa. `endTime` cần
  có `startTime` và phải lớn hơn.

### 4.4. Tạo ảnh hoặc video (tốn phí)

**Bước 1 — chọn model và thông số.** Gọi `bdesign_generation_models`, rồi
`bdesign_generation_model_get` để biết giá trị hợp lệ. Tên trường trong `parameterSchema`
khác tên trường trên card:

| `parameterSchema` | Trường trên card |
| --- | --- |
| `aspect_ratio` | `aspectRatio` |
| `wmOutputQuality` | `outputQuality` |
| `wmDuration` | `duration` (dạng `"5s"`) |
| `wmSound` | `sound` |
| `quality` | `quality` |
| `characterOrientation` | `characterOrientation` |

Đặt thông số **trên card**. Bỏ trống thì dùng mặc định của model. Giá trị bạn đã đặt không
bao giờ bị thay; model không hỗ trợ thì bị từ chối.

**Bước 2 — cách dùng ảnh tham chiếu.** `@Image1` là ảnh thứ nhất trong `referenceCardIds`,
tương tự `@Video1`, `@Audio1`.

- Model chỉ nhận khung đầu/cuối: ảnh theo thứ tự là khung đầu, rồi khung cuối.
- Model nhận cả khung lẫn tham chiếu: mặc định mọi ảnh là tham chiếu chung. Muốn ảnh làm
  khung đầu, viết đúng cú pháp `@Image1 as the first frame` (hoặc `last frame`). Đã dùng cú
  pháp này thì nó phải bao phủ **mọi** ảnh đính kèm.

**Bước 3 — xin phép, rồi gửi.** Nói rõ model, thông số và việc sẽ tính phí. `mode`, `modelId`
và `prompt` phải khớp card. Nên bỏ qua `references` và `parameters`: server lấy từ card.

`bdesign_generation_submit`:

```json
{
  "projectId": "<projectId>",
  "commandId": "tao-canh-1-9c21",
  "sourceCardId": "canh-1",
  "mode": "video",
  "modelId": "seedance-2",
  "prompt": "Use @Image1 as the first frame. Camera đẩy chậm vào ly cà phê."
}
```

- **Luôn truyền `commandId`.** Thiếu nó, mỗi lần gọi là một job mới, tính phí mới.
- Kiểm tra trước (precheck) thất bại thì Canvas không đổi và không mất phí.
- Kết quả có `wmTaskId`, `status`, `outputCardId` (bằng `output:<commandId>`).

**Bước 4 — theo dõi** tới khi `succeeded` hoặc `failed`, cách nhau 10–30 giây:

```json
{ "generationId": "<wmTaskId>", "projectId": "<projectId>" }
```

Dùng với `bdesign_generation_status`. Đọc trạng thái ở `generation.status` nếu có, ngược lại
ở `status`. Chính lần gọi này đồng bộ kết quả lên card output, nên đừng bỏ qua.

**Bước 5 — lấy kết quả.** Card output có `assetId` của Asset mới. Server đã tự đặt card đó
lên Canvas; không tạo thêm card trùng.

Nếu job thất bại, báo nguyên văn lỗi. Muốn chạy lại phải được người dùng đồng ý và dùng
`commandId` mới. Nếu lỗi nói job *có thể đã tồn tại*, yêu cầu người dùng kiểm tra Genway
console trước; tuyệt đối không tự gửi lại.

### 4.5. Nối cảnh từ khung hình cuối

Thao tác cục bộ, miễn phí: trích khung cuối của video, đặt lên Canvas và tạo sẵn card
`generation` tiếp theo.

`bdesign_canvas_continue_from_tail`:

```json
{
  "projectId": "<projectId>",
  "commandId": "noi-canh-4be0",
  "sourceCardId": "clip-nguon",
  "prompt": "Camera tiếp tục lùi ra, hơi nước bay lên."
}
```

- Prompt được thêm sẵn câu `Use @Image1 as the first frame.`
- `modelId` là tùy chọn; nếu bỏ trống và model của card nguồn không nhận khung đầu thì dùng
  `seedance-2`.
- `position` nhận `"first"`, `"last"` (mặc định) hoặc số giây.
- Kết quả có trường `next`: đó là yêu cầu tạo **tốn phí**, chưa được gửi. Cho người dùng xem
  card trước, rồi mới gửi theo mục 4.4 (tự thêm `commandId`).

Chỉ cần lấy một khung hình thành Asset thì dùng `bdesign_asset_extract_frame`.

### 4.6. Chỉnh Timeline

**Đo thời lượng trước khi thêm clip.** Asset được import không có `durationMs`, và server
không đối chiếu `sourceDuration` với file thật: khai 60 giây cho video 6 giây vẫn render ra
video 60 giây.

```bash
ffprobe -v error -show_entries format=duration -of csv=p=0 /duong/dan/canh-quay.mp4
```

Với Asset sinh trong ứng dụng, file nằm ở `data/project-assets/<objectKey>` (`objectKey` lấy
từ `bdesign_asset_get`; nếu đặt `BEATDESIGN_DATA_DIR` thì thay cho `data/`).

Ví dụ với video và nhạc đều dài 6 giây. Timeline được tự tạo ở lần ghi đầu tiên.

`bdesign_editor_edit`:

```json
{
  "projectId": "<projectId>",
  "commandId": "dung-timeline-a1d9",
  "operations": [
    {
      "type": "add_clip",
      "clipId": "c1",
      "assetId": "<videoAssetId>",
      "name": "Cảnh mở đầu",
      "sourceType": "video",
      "sourceDuration": 6
    },
    { "type": "split_clip", "clipId": "c1", "sourceTime": 3, "rightClipId": "c2" },
    { "type": "trim_clip", "clipId": "c2", "inPoint": 4, "outPoint": 6 },
    {
      "type": "add_clip",
      "clipId": "nhac",
      "assetId": "<audioAssetId>",
      "name": "Nhạc nền",
      "sourceType": "audio",
      "sourceDuration": 6,
      "audioRole": "music"
    },
    { "type": "trim_clip", "clipId": "nhac", "inPoint": 0, "outPoint": 5 },
    { "type": "update_audio", "clipId": "nhac", "patch": { "volume": 0.4, "fadeOut": 1 } },
    {
      "type": "add_overlay",
      "clipId": "logo",
      "assetId": "<imageAssetId>",
      "name": "Logo",
      "startTime": 0,
      "duration": 2,
      "x": 0.85,
      "y": 0.15,
      "width": 0.15
    }
  ]
}
```

**Mốc thời gian** (đơn vị giây):

| Trường | Tính theo |
| --- | --- |
| `startTime` | Timeline |
| `split_clip.sourceTime`, `trim_clip.inPoint` / `outPoint` | **File nguồn**, không phải Timeline |
| `duration` | Độ dài trên Timeline |

**Hành vi cần nhớ:**

- Nếu node có `startTime` / `endTime` (đọc bằng `bdesign_canvas_get`), đặt clip đúng
  `startTime` đó và cắt bằng `trim_clip` khi video dài hơn `endTime - startTime`. Đặt
  `clipId` là `clip:slot:<cardId>` để nút "Add to timeline" trên Canvas nhận ra và cập nhật
  đúng clip.
- `add_clip` không có `startTime` thì nối vào cuối track. Có `startTime` thì **được phép**
  chồng lên clip khác, và lỗi này sẽ chặn render.
- `trim_clip` không dời clip phía sau. `move_clip` từ chối nếu gây chồng trên cùng track.
- `remove_clip` kèm `"ripple": true` mới kéo các clip phía sau lên.
- `set_clip_duration` chỉ cho clip ảnh. `update_audio` chỉ cho clip âm thanh.
- Overlay: `x`, `y` là tọa độ **tâm**, chuẩn hóa 0–1; `width` là tỉ lệ so với bề rộng khung.
  Sửa bằng `update_overlay`, đổi ảnh bằng `replace_overlay_asset`.
- Take (bản thay thế của một clip video): `add_take` rồi `activate_take`;
  `takeId: null` để về bản gốc. Take phải dài ít nhất bằng clip. Không `split_clip` được khi
  đang bật take.
- Không dùng `set_render` thủ công; `bdesign_editor_render` tự làm.

`bdesign_editor_snapshot` cho biết clip nào đang hiển thị tại một thời điểm. Đây là thông tin
ngữ nghĩa, không phải ảnh chụp khung hình.

### 4.7. Phụ đề

Nhập cả file SRT (truyền `filePath` tuyệt đối hoặc nội dung `srt`). Mặc định **thay toàn bộ**
track phụ đề; dùng `"replace": false` để thêm vào. SRT sai định dạng thì phụ đề cũ giữ nguyên.

`bdesign_editor_import_srt`:

```json
{
  "projectId": "<projectId>",
  "commandId": "phu-de-52ce",
  "srt": "1\n00:00:00,500 --> 00:00:02,000\nCà phê rang mới\n\n2\n00:00:02,500 --> 00:00:04,000\nThơm từ giọt đầu"
}
```

Sửa từng câu bằng `upsert_caption`; đổi kiểu chung bằng `set_caption_style`
(`classic`, `bold`, `boxed`, `minimal`); chỉnh cỡ và vị trí một câu bằng `update_caption`.

### 4.8. Kiểm tra và xuất MP4

Render bị từ chối nếu chẩn đoán có mục `severity: "error"` (khoảng trống, chồng clip, thiếu
media, take quá ngắn, overlay ngoài phạm vi video). `warning` không chặn. Nhạc dài hơn hình
cũng tính là khoảng trống. Timeline có phụ đề còn cần `ffmpeg` có `drawtext` (mục 1.1); nếu
thiếu, đừng xóa phụ đề để render cho qua mà hãy báo người dùng.

`bdesign_editor_diagnostics`:

```json
{ "projectId": "<projectId>" }
```

Đọc `version` bằng `bdesign_editor_get`, rồi render.

`bdesign_editor_render`:

```json
{ "projectId": "<projectId>", "expectedRevision": <timelineRevision> }
```

Kết quả là một Asset MP4 trong Project; `asset.localPath` là đường dẫn file trên máy. Khung
hình 30 fps, 1920×1080, hoặc 1080×1920 nếu clip hình đầu tiên là video dọc.

`bdesign_editor_view`:

```json
{ "projectId": "<projectId>", "time": 1 }
```

### 4.9. Cài đặt Project

`bdesign_project_update`:

```json
{
  "projectId": "<projectId>",
  "expectedRevision": <settingsRevision>,
  "commandId": "cai-dat-e771",
  "idempotencyKey": "cai-dat-e771",
  "patch": {
    "description": "Video giới thiệu cà phê rang mới",
    "cover": { "mode": "manual", "assetId": "<imageAssetId>" }
  }
}
```

`patch` nhận `name`, `description` (≤ 140 ký tự), `cover`. Ảnh bìa thủ công phải là Asset ảnh
của Project; `{ "mode": "auto" }` trả về chế độ tự chọn.

### 4.10. Thư mục và Element

Thao tác tổ chức yêu cầu **đủ cả ba**: `commandId`, `idempotencyKey`, `expectedRevision`.
Lệch phiên bản thì không tự áp lại: đọc lại, xem thay đổi, rồi quyết định.

`bdesign_organization_get`:

```json
{ "projectId": "<projectId>" }
```

`bdesign_organization_apply`:

```json
{
  "projectId": "<projectId>",
  "commandId": "to-chuc-0d4b",
  "idempotencyKey": "to-chuc-0d4b",
  "expectedRevision": <organizationRevision>,
  "operations": [
    { "type": "create_folder", "folderId": "thu-muc-tham-chieu", "name": "Tham chiếu", "parentId": null },
    { "type": "assign_assets", "assetIds": ["<imageAssetId>"], "folderId": "thu-muc-tham-chieu" },
    {
      "type": "create_element",
      "elementId": "element-logo",
      "name": "Logo",
      "kind": "prop",
      "description": "Nhận diện thương hiệu",
      "versionId": "element-logo-v1",
      "assetId": "<imageAssetId>"
    }
  ]
}
```

- Thư mục chỉ là phân loại logic, không di chuyển file.
- `kind` của Element: `character`, `scene`, `prop`, `voice`.
- Xóa thư mục cần gọi `organization_get` với `preview: { "folderId": "..." }` trước, rồi
  truyền `previewRevision`.
- Tìm Asset bằng `bdesign_asset_query` (có phân trang bằng `cursor`).

Cùng yêu cầu ba trường cũng áp dụng cho thao tác nhóm và Element **trên Canvas**
(`create_group`, `bind_element`, …) trong `bdesign_canvas_apply`, với phiên bản Canvas.

### 4.11. Workflow template

Lưu các bước trên Canvas thành mẫu, rồi chèn lại. Không bao giờ tự tạo media.

`bdesign_workflow_template_preview`:

```json
{ "projectId": "<projectId>", "preview": { "selectedCardIds": ["anh-san-pham", "canh-1"] } }
```

Giữ lại `sourceCanvasRevision` và `definitionDigest`. Khi lưu mới, `expectedRevision` là `0`.

`bdesign_workflow_template_apply`:

```json
{
  "projectId": "<projectId>",
  "commandId": "luu-mau-88fa",
  "idempotencyKey": "luu-mau-88fa",
  "expectedRevision": 0,
  "command": {
    "type": "workflow.template.capture",
    "templateId": "mau-canh-san-pham",
    "name": "Cảnh sản phẩm",
    "selectedCardIds": ["anh-san-pham", "canh-1"],
    "sourceCanvasRevision": <sourceCanvasRevision>,
    "definitionDigest": "<definitionDigest>"
  }
}
```

Để chèn, đọc mẫu bằng `bdesign_workflow_template_get` để biết `revision` và các `slots`, xem
trước, rồi áp dụng với `expectedRevision` là phiên bản **Canvas** của Project đích.

`bdesign_workflow_template_apply`:

```json
{
  "projectId": "<projectId>",
  "commandId": "chen-mau-3e19",
  "idempotencyKey": "chen-mau-3e19",
  "expectedRevision": <canvasRevision>,
  "command": {
    "type": "workflow.template.instantiate",
    "templateId": "mau-canh-san-pham",
    "templateRevision": 1,
    "instanceId": "lan-chen-1",
    "bindings": { "slot-1": { "assetId": "<imageAssetId>" } },
    "placement": { "x": 80, "y": 900 }
  }
}
```

---

## 5. Danh sách tool

Cột "Ghi" cho biết tool có làm thay đổi dữ liệu không.

| Tool | Công dụng | Ghi |
| --- | --- | --- |
| `bdesign_skill_list`, `bdesign_skill_get` | Skill sáng tạo đi kèm (hiện danh mục đang rỗng) | Không |
| `bdesign_project_list`, `bdesign_project_get` | Liệt kê, đọc Project | Không |
| `bdesign_project_create` | Tạo Project | Có |
| `bdesign_project_update` | Đổi tên, mô tả, ảnh bìa | Có |
| `bdesign_project_target`, `bdesign_project_open` | Chọn Project, lấy link xem | Không |
| `bdesign_asset_list`, `bdesign_asset_get`, `bdesign_asset_query` | Liệt kê, đọc, tìm Asset | Không |
| `bdesign_asset_import` | Import file cục bộ | Có |
| `bdesign_asset_extract_frame` | Trích khung hình thành Asset (cần `ffmpeg`) | Có |
| `bdesign_canvas_get`, `bdesign_canvas_search`, `bdesign_canvas_view` | Đọc, tìm, xem Canvas | Không |
| `bdesign_canvas_apply` | Sửa Canvas tăng dần | Có |
| `bdesign_canvas_continue_from_tail` | Nối cảnh từ khung cuối (cần `ffmpeg`) | Có |
| `bdesign_generation_models`, `bdesign_generation_model_get` | Model và thông số | Không |
| `bdesign_generation_submit` | Gửi job tạo media | **Có, tốn phí** |
| `bdesign_generation_status` | Làm mới trạng thái, đồng bộ lên Canvas | Có |
| `bdesign_generation_history` | Lịch sử tạo; cũng tiếp tục theo dõi job dang dở | Không |
| `bdesign_editor_get`, `bdesign_editor_snapshot`, `bdesign_editor_diagnostics`, `bdesign_editor_view`, `bdesign_editor_history` | Đọc, kiểm tra Timeline; lịch sử lệnh | Không |
| `bdesign_editor_edit`, `bdesign_editor_import_srt` | Sửa Timeline, nhập phụ đề | Có |
| `bdesign_editor_render` | Xuất MP4 (cần `ffmpeg`, `ffprobe`) | Có |
| `bdesign_organization_get`, `bdesign_organization_apply` | Thư mục và Element | `apply`: có |
| `bdesign_workflow_template_list`, `_get`, `_preview`, `_apply` | Workflow template | `apply`: có |
| `bdesign_timeline_usage` | Clip đang dùng Asset và đoạn nguồn nào | Không |

---

## 6. Model tạo ảnh và video

Danh sách dưới đây để định hướng. Nguồn chính xác là `bdesign_generation_models` (đã lọc
theo tính năng ảnh/video người dùng bật) và `bdesign_generation_model_get`.

**Ảnh** (đều nhận ảnh tham chiếu): `muse-image`, `nano-banana-pro`, `nano-banana-2`,
`nano-banana-2-lite`, `grok-imagine-image-2.0`, `seedream-4.5`, `seedream-5-lite`,
`seedream-5-pro`, `seedream-5.5`, `gpt-image-2.6-sunburst`, `gpt-image-2.6-flare`.

**Video:**

| `modelId` | Ảnh tham chiếu tối đa | Khung đầu / cuối | Thời lượng mặc định |
| --- | --- | --- | --- |
| `muse-video` | 20 (kèm 5 video, 5 âm thanh) | Chỉ khung đầu | 10s |
| `veo-3.1-lite` | 0 | Đầu và cuối | 8s |
| `grok-imagine-video-1.5` | 7 | Đầu và cuối | 8s |
| `kling-v4`, `kling-3`, `kling-2.6` | 0 | Đầu và cuối | 5s |
| `kling-3-motion-control`, `kling-2.6-motion-control` | 0 | 1 ảnh + 1 video chuyển động | — |
| `seedance-2.5` | 16 | Đầu và cuối | 5s |
| `seedance-2.5-flash` | 10 | Đầu và cuối | 5s |
| `seedance-2`, `seedance-2-fast`, `seedance-2-mini` | 9 | Đầu và cuối | 5s |

Một card tham chiếu tối đa 20 card. Không có phân tích video: `mode: "analysis"` bị từ chối.
Cách ánh xạ tham chiếu chi tiết: [PROVIDERS.md](PROVIDERS.md#how-references-are-sent).

---

## 7. Xử lý lỗi

Có hai dạng lỗi: `isError: true` (sai schema, lỗi hệ thống, lỗi tạo media, lỗi render) và
kết quả bình thường có `ok: false` (lỗi lệnh, mã `INVALID_COMMAND`, `NOT_FOUND`,
`REVISION_CONFLICT`, `COMMAND_FAILED`). Trường lạ trong một thao tác bị từ chối, nhưng trường
lạ bên trong `card` bị bỏ qua (quy tắc 4).

| Thông báo | Cách xử lý |
| --- | --- |
| `No BeatDesign project is selected` | Truyền `projectId` |
| `Idempotency key is already bound to a different command` | Truyền cả `commandId` và `idempotencyKey`, hoặc chỉ `commandId` |
| `Organization Canvas operations require explicit …` | Thêm đủ ba trường ở mục 4.10 |
| `REVISION_CONFLICT` | Đọc lại trạng thái; nếu kết quả có `retry` thì làm theo một lần, không lặp liên tục |
| `Connect a Genway API key before generating` | Nhờ người dùng nhập key trong Connections |
| `… generation is turned off` | Nhờ người dùng bật lại trong Connections |
| `… does not match the reviewed Canvas node` | Đọc lại card; gửi đúng `mode`, `modelId`, `prompt`; bỏ `references`, `parameters` |
| `This generation command has already been submitted` | Job đã được gửi. Xem lịch sử và Canvas, không tạo `commandId` mới để "thử lại" |
| `… already has an active task` / `active output` | Đợi job hiện tại, theo dõi bằng `generation_status` |
| `Timeline diagnostics failed: <mã>` | Chạy `editor_diagnostics`, sửa mọi lỗi rồi render lại |
| `Editor operation N (…) could not be applied` | Kiểm tra chồng clip, điểm cắt nằm ngoài đoạn nguồn, take đang bật |
| `External Canvas asset cards require a project assetId` | Import hoặc tạo Asset trước |
| `No such filter: 'drawtext'` | `ffmpeg` không vẽ được chữ; xem mục 1.1 |
| Thiếu `ffmpeg` / `ffprobe` | Cài đặt, hoặc đặt biến ở mục 1.5 rồi kết nối lại |

Gặp cùng một lỗi hai lần thì dừng và báo người dùng, không lặp vô hạn.

---

## 8. Giới hạn hiện tại

- Tích hợp Genway được viết theo tài liệu API và **chưa được kiểm chứng bằng lệnh gọi trả
  phí thật**.
- `bdesign_editor_snapshot` không render hình.
- Hàng đợi 20 job chạy song song (**Generate all** trên Canvas) do server BeatDesign giữ và gửi,
  kể cả khi đã đóng trình duyệt. MCP chưa có tool đưa node vào hàng đợi này:
  `bdesign_generation_submit` gửi ngay; khi Genway báo đã đủ số job đang chạy, hãy đợi một job
  xong rồi gửi lại.
- Không có tool xóa Project, xóa Asset, hủy job, xem giá hay số dư.
- Lịch sử lệnh là nhật ký có giới hạn dùng cho gửi lại, không phải nhật ký kiểm toán.
- Tối đa 500 thao tác mỗi lô; thân yêu cầu HTTP tối đa 2 MB.

---

## 9. Đoạn dán vào `CLAUDE.md` / `AGENTS.md`

Dùng khi Agent làm việc ở repo khác nhưng điều khiển BeatDesign:

```markdown
## BeatDesign MCP
Hướng dẫn đầy đủ: /ABS/BeatDesign/docs/MCP-AGENT-GUIDE.vi.md — đọc trước khi ghi.
- Luôn truyền `projectId`; luôn kiểm tra `ok` và `changedIds` sau khi ghi.
- Mỗi lần ghi mới dùng `commandId` mới, duy nhất; chỉ dùng lại để gửi lại y nguyên.
- `upsert_card` thay cả card: đọc trước, gửi đầy đủ.
- `bdesign_generation_submit` tốn tiền: hỏi người dùng trước, không tự gửi lại.
- Đo thời lượng bằng `ffprobe` trước khi `add_clip`.
- Kết thúc bằng `workspaceUrl` để người dùng kiểm tra.
```
