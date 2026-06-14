# Timed-cycle presentation script

Tài liệu này là script thuyết trình khi demo `MOCK_SCENARIO="timed-cycle"`. Mục tiêu là không chỉ mở dashboard xem dữ liệu, mà trình bày được toàn bộ luồng kỹ thuật: telemetry, state machine, command, ACK, recovery timer, StateSync metadata, và dữ liệu lưu trong backend.

## 1. Mục tiêu demo

Sau phần này, người nghe cần thấy được 5 ý:

1. Telemetry cảm biến đi từ gateway lên backend qua HTTP/3 Datagram.
2. Backend chỉ tưới khi rule `moisture < 20` và `light > 500` đúng.
3. Command điều khiển đi qua reliable bidirectional stream và có `commandId`.
4. State machine chạy đúng thứ tự `MONITORING -> WATERING -> RECOVERY -> MONITORING`.
5. `seq` và `commandId` phục vụ hai việc khác nhau:
   - `seq`: theo dõi thứ tự telemetry và hỗ trợ StateSync.
   - `commandId`: chống lặp lệnh điều khiển và đối chiếu ACK.

## 2. Chuẩn bị màn hình

Nên chia màn hình thành 4 vùng:

| Vùng | Nội dung | Mục đích khi nói |
|---|---|---|
| Terminal Backend | `npm run start:dev` | Chứng minh backend state machine, command, WebTransport server. |
| Terminal Mock | `MOCK_SCENARIO=timed-cycle npm run start:mock` | Chứng minh telemetry, command receive, ACK, completion ACK. |
| Frontend Dashboard | `http://localhost:5173` | Chứng minh UI nhận state/remaining time/realtime. |
| MongoDB/REST kiểm chứng | `mongosh` hoặc Swagger/API | Chứng minh dữ liệu không chỉ hiện ở UI mà có lưu state/log. |

Nếu không đủ màn hình, ưu tiên:

1. Mock terminal.
2. Backend terminal.
3. Frontend dashboard.

## 3. Lệnh chạy demo

Backend:

```bash
cd dadn-server/backend
npm run webtransport:cert
npm run start:dev
```

Frontend:

```bash
cd dadn-frontend/frontend
npm run dev
```

Mock:

```bash
cd dadn-server/backend
export MOCK_SCENARIO="timed-cycle"
npm run start:mock
```

Reset DB trước khi demo nếu muốn log đẹp, `lastSeq` bắt đầu lại từ đầu:

```bash
mongosh dadn --eval "db.device_states.deleteMany({deviceId:'node_01'}); db.sensor_readings.deleteMany({'meta.nodeId':'node_01'}); db.event_logs.deleteMany({deviceId:'node_01'}); db.irrigation_events.deleteMany({nodeId:'node_01'}); db.device_system_logs.deleteMany({});"
```

## 4. Script nói mở đầu

Nói:

> Em sẽ không chỉ trình bày dashboard, mà sẽ đi theo từng event trong hệ thống. Mỗi dòng log ở mock đại diện cho một gói tin hoặc một lệnh thật trong kiến trúc. Bên trái là mock gateway gửi telemetry và nhận command; bên phải là backend xử lý state machine; dashboard chỉ là lớp hiển thị cuối cùng.

Sau đó chỉ vào dòng mock:

```text
[mock] scenario=timed-cycle
```

Nói:

> Scenario này được thiết kế cố ý: 2 lần đầu gửi dữ liệu an toàn, lần thứ 3 mới trigger tưới, sau đó gửi thêm dữ liệu trong lúc WATERING và RECOVERY để chứng minh hệ thống không retrigger sai.

## 5. Bước 1 - StateSync trước telemetry

Log cần chỉ:

```text
[statesync] -> StateSyncRequest nodeId=node_01 lastSeenSeq=0 lastCommandId=none
[statesync] <- StateSnapshot state=MONITORING remainingSeconds=0 latestCommandId=...
[mock] StateSync complete -> unlock telemetry datagrams
```

Nói:

> Trước khi gateway gửi telemetry, nó phải hỏi backend trạng thái hiện tại. Request này mang `nodeId`, `lastSeenSeq` và `lastCommandId`. Backend trả snapshot gồm state hiện tại, thời gian còn lại nếu đang tưới hoặc recovery, và command mới nhất. Chỉ sau khi sync xong thì telemetry mới được mở.

Ý nghĩa kỹ thuật:

- `lastSeenSeq` giúp backend biết gateway đang ở mốc telemetry nào.
- `lastCommandId` giúp kiểm tra lệnh cuối gateway/thiết bị đã biết.
- `remainingSeconds` giúp khôi phục timer nếu reconnect giữa chu kỳ.

## 6. Bước 2 - Telemetry an toàn, không tưới

Log cần chỉ:

```text
[datagram] telemetry seq=1 ... moisture=56 light=420
[backend-state] state=MONITORING remaining=0s action=none
```

Nói:

> Đây là telemetry đầu tiên. `moisture=56` và `light=420` không thỏa rule vì độ ẩm không thấp hơn 20 và ánh sáng không vượt 500. Backend vẫn giữ MONITORING.

Tiếp tục chỉ:

```text
[datagram] telemetry seq=2 ... moisture=49 light=455
```

Nói:

> Lần thứ hai vẫn trong vùng an toàn nhưng giá trị khác lần đầu. Mục đích là chứng minh đây không phải dữ liệu bị hard-code giống nhau; backend xử lý từng telemetry riêng.

Điểm cần nhấn:

- `seq=1`, `seq=2` tăng theo từng telemetry.
- Telemetry chỉ làm thay đổi state nếu rule đúng.

## 7. Bước 3 - Telemetry trigger tưới

Log cần chỉ:

```text
[datagram] telemetry seq=3 ... moisture=16 light=720
[stream] Command received commandId=... action=start_pump durationSec=15
[hardware] execute once commandId=... action=start_pump
[stream] ACK sent commandId=... state="pump_on" success=true
```

Nói:

> Ở đây telemetry thứ ba có `moisture=16`, thấp hơn ngưỡng 20, và `light=720`, cao hơn ngưỡng 500. Backend chuyển từ MONITORING sang WATERING và phát command `start_pump`.

Sau đó chỉ vào `commandId`:

> `commandId` là định danh duy nhất cho lệnh điều khiển. Mock lưu commandId đã thực thi; nếu cùng commandId bị gửi lại, mock sẽ không bật bơm lần nữa mà chỉ ACK lại. Đây là cơ chế idempotency.

Điểm cần nhấn:

- Telemetry dùng `seq`.
- Command dùng `commandId`.
- Hai giá trị này không thay thế nhau.

## 8. Bước 4 - WATERING có countdown và không retrigger

Log cần chỉ:

```text
[backend-state] state=WATERING remaining=14s action=start_pump
[backend-state] state=WATERING remaining=12s action=start_pump
```

Nói:

> Backend đã có timer WATERING. Trên frontend, tab Watering được bật và time remaining đếm ngược theo từng giây.

Sau đó chỉ:

```text
[datagram] telemetry seq=4 ... moisture=47 light=480
[backend-state] state=WATERING remaining=10s action=none
```

Nói:

> Trong lúc đang WATERING, mock vẫn gửi một telemetry an toàn. Backend không quay lại MONITORING và cũng không trigger thêm lệnh mới; nó chỉ giữ WATERING cho đến khi hết thời gian hoặc nhận confirm kết thúc tưới.

Giải thích `action=none`:

> `action=none` không có nghĩa là mất state. Nó nghĩa là ở event này backend không phát command mới. State vẫn là WATERING.

## 9. Bước 5 - Kết thúc WATERING và chuyển RECOVERY

Log cần chỉ:

```text
[datagram] telemetry seq=5 ... phase=05_SAFE_AFTER_WATERING_START_RECOVERY
[stream] Command received commandId=... action=stop_pump durationSec=10
[stream] ACK sent commandId=... state="WATERING done" success=true
[backend-state] state=RECOVERY remaining=10s action=none
```

Nói:

> Khi WATERING hết thời gian, backend chuyển sang RECOVERY. Lúc này backend đã có `recoverEndsAt`, tức recovery có duration riêng. Nếu có ACK `WATERING done` tới trễ, backend không dùng nó để đóng RECOVERY; backend chỉ chờ `RECOVERY done`.

Nếu trong log thấy `stop_pump`:

> Ở path timeout bằng telemetry, backend phát `stop_pump` để đảm bảo bơm tắt. Sau khi bơm tắt, state đã là RECOVERY và backend bắt đầu đếm recovery duration.

Điểm cần nhấn:

- `WATERING done` là confirm kết thúc tưới.
- `WATERING done` không phải confirm kết thúc recovery.

## 10. Bước 6 - RECOVERY có thời gian chờ

Log cần chỉ:

```text
[backend-state] state=RECOVERY remaining=8s action=none
[backend-state] state=RECOVERY remaining=6s action=none
```

Nói:

> Đây là phần quan trọng. RECOVERY không phải nhảy qua ngay. Nó có thời gian chờ để cảm biến ổn định. Trong thời gian này mock không gửi telemetry, giống hành vi IoT thật: khi đang bơm hoặc recovery thì thiết bị tạm dừng gửi telemetry.

Trên frontend:

> Dashboard lúc này chỉ cho tab Recovering active, các tab khác bị xám. Time remaining giảm dần từng giây để người dùng thấy hệ thống đang chờ ổn định.

## 11. Bước 7 - Kết thúc RECOVERY

Log cần chỉ:

```text
[datagram] telemetry seq=6 ... phase=06_SAFE_AFTER_RECOVERY
[backend-state] state=RECOVERY remaining=0s action=none
[backend-state] state=MONITORING remaining=0s action=none
```

Nói:

> Khi recovery timer hết, backend quay lại MONITORING. Đây là kết thúc một chu kỳ khép kín: MONITORING, WATERING, RECOVERY, rồi MONITORING.

Kết luận claim:

> Như vậy demo chứng minh state machine tuần tự, có timer recovery, và không có việc telemetry an toàn trong lúc recovery làm hệ thống nhảy state sai.

## 12. Bước 8 - Kiểm chứng bằng database hoặc API

Sau demo, chạy:

```bash
curl "http://localhost:3000/state/node_01"
```

Nói:

> API state cho thấy state hiện tại, remainingSeconds, latestCommandId và lastTelemetrySeq. Đây là snapshot backend dùng cho dashboard và StateSync.

Chạy:

```bash
curl "http://localhost:3000/event-logs?deviceId=node_01&limit=20"
```

Nói:

> Event logs chứng minh các transition không chỉ xuất hiện trên terminal mà đã được lưu trong backend.

MongoDB verification:

```bash
mongosh dadn --eval "db.event_logs.find({deviceId:'node_01'}, {state:1, action:1, moisture:1, light:1, timestamp:1}).sort({timestamp:1}).pretty()"
```

## 13. Giải thích nhanh `seq`, `commandId`, và cách so sánh

Nói:

> `seq` và `commandId` là hai cơ chế khác nhau. `seq` thuộc telemetry, còn `commandId` thuộc control command.

| Giá trị | Thuộc kênh nào | Ai tạo | Dùng để làm gì | So sánh với gì |
|---|---|---|---|---|
| `seq` | Telemetry datagram | Gateway/mock | Đánh số gói telemetry | Backend so với `lastTelemetrySeq` khi StateSync để phát hiện gap |
| `commandId` | Reliable command stream | Backend | Định danh lệnh điều khiển | Thiết bị/mock so với `lastCommandId` để chống lặp; backend so ACK với pending command |

Ví dụ nói:

> Khi mock gửi `seq=3`, backend biết đây là telemetry thứ ba của phiên mock. Nhưng khi backend gửi `commandId=948d...`, đó là một lệnh điều khiển riêng. Nếu command này bị gửi lại, thiết bị nhìn commandId trùng và không bật bơm lần hai.

## 14. Nếu log có `lastSeq` lớn hơn seq mock

Nói:

> Nếu thấy mock gửi `seq=1` nhưng backend state poll hiển thị `lastSeq=49`, đó là do database còn state từ lần chạy trước. Backend giữ max seq đã biết để không rollback sequence. Trước khi demo chính thức nên reset MongoDB để log sạch.

Reset:

```bash
mongosh dadn --eval "db.device_states.deleteMany({deviceId:'node_01'}); db.sensor_readings.deleteMany({'meta.nodeId':'node_01'}); db.event_logs.deleteMany({deviceId:'node_01'}); db.irrigation_events.deleteMany({nodeId:'node_01'}); db.device_system_logs.deleteMany({});"
```

## 15. Kết luận cuối demo

Nói:

> Qua timed-cycle, hệ thống chứng minh được kiến trúc patent ở mức flow: telemetry đi qua datagram, command và ACK đi qua stream tin cậy, state machine chạy tuần tự, command có idempotency bằng commandId, và state/remaining time được backend quản lý để dashboard hiển thị realtime. Dashboard là phần nhìn thấy cuối cùng; phần quan trọng hơn là log và database chứng minh từng bước xử lý trong backend.
