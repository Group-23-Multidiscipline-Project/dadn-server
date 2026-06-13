# Event Chaining Flow Documentation

## Tổng quan Event Chaining

Event chaining là sequential decision-making process với 3 trạng thái tuần tự bắt buộc: `MONITORING -> WATERING -> RECOVERY`, được thiết kế để xử lý sensor recovery time trong smart agriculture.

- `MONITORING`: nhận sensor data định kỳ, kiểm tra điều kiện kích hoạt tưới.
- `WATERING`: bơm chạy 15 giây trong cấu hình demo hiện tại.
- `RECOVERY`: chờ 10 giây để sensor ổn định trước khi quay lại `MONITORING`.

## Backend Logic

- State lưu theo `deviceId` trong collection `device_states`.
- Log chuỗi trạng thái trong collection `event_logs`.
- Realtime frontend qua WebSocket namespace `/events`.
- WebTransport HTTP/3 nhận telemetry qua Datagram và control/event qua reliable bidirectional stream.
- StateSync dùng `nodeId`, `lastSeenSeq`, `lastCommandId` và trả về `StateSnapshot` có `remainingSeconds`, `latestCommandId`.

## Database Collections

### `device_states`

- `deviceId`: định danh thiết bị, unique.
- `state`: `MONITORING | WATERING | RECOVERY`.
- `stateStartedAt`: thời điểm bắt đầu state hiện tại.
- `wateringEndsAt`: mốc kết thúc WATERING.
- `recoverEndsAt`: mốc kết thúc RECOVERY.
- `latestCommandId`: command mới nhất Backend đã cấp phát.
- `lastTelemetrySeq`: telemetry sequence mới nhất Backend đã xử lý.
- `updatedAt`: thời điểm cập nhật.

### `event_logs`

- `deviceId`.
- `humidity`.
- `light`.
- `state`.
- `action`.
- `timestamp`.
- `metadata`: `traceId`, `trigger`, `durationSeconds`, `telemetrySeq`.

## Key Characteristics

- Sequential: bắt buộc `MONITORING -> WATERING -> RECOVERY -> MONITORING`.
- Rule: chuyển `MONITORING -> WATERING` khi `moisture < 20` và `light > 500`.
- Recovery time: 10 giây trong cấu hình demo hiện tại.
- Confirm guard: `WATERING done` chỉ được dùng để chuyển `WATERING -> RECOVERY`; nếu ACK này tới trễ khi backend đã ở `RECOVERY` thì backend bỏ qua và tiếp tục chờ `RECOVERY done`.
- `RECOVERY done` là confirm duy nhất được dùng để chuyển `RECOVERY -> MONITORING`.
- State persistence: DB tracking theo `deviceId`.
- Fault tolerant: Backend enforce duration, ESP32 có timer backup, Edge Gateway dùng StateSync sau reconnect.
