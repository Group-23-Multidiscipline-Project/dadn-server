# Giải thích flow trong repo DADN

Tài liệu này mô tả luồng đang có trong repo theo từng bước, từ ESP32 đọc cảm biến, gateway chuyển dữ liệu về backend, backend xử lý event-chaining, lưu database, phát realtime, gửi lệnh điều khiển bơm và frontend hiển thị dashboard.

## 1. Bức tranh tổng quan

Repo hiện có 3 phần chính:

- `dadn-server/iot`: firmware ESP32/PlatformIO. Phần này đọc cảm biến, điều khiển relay bơm, hiển thị LCD và trao đổi JSON qua Serial với edge gateway.
- `dadn-server/backend`: backend NestJS. Phần này nhận telemetry qua WebTransport HTTP/3, lưu MongoDB, xử lý state machine `MONITORING -> WATERING -> RECOVERY`, phát WebSocket realtime và gửi command ngược về thiết bị.
- `dadn-frontend/frontend`: frontend React/Vite. Phần này là dashboard có các tab Monitoring, Watering, Recovering và Logs.

Flow end-to-end có thể tóm tắt như sau:

```text
ESP32 sensors
  -> Serial JSON
  -> Edge gateway script
  -> WebTransport telemetry datagram
  -> Backend DeviceIngestService
  -> MongoDB sensor_readings
  -> EventChainingService
  -> MongoDB device_states/event_logs/system logs
  -> WebSocket /events
  -> DeviceCommandService
  -> WebTransport command stream
  -> Edge gateway
  -> Serial JSON command
  -> ESP32 pump relay + ACK
```

## 2. Backend khởi động như thế nào

Điểm vào backend nằm ở `dadn-server/backend/src/main.ts`.

1. NestJS tạo app từ `AppModule`.
2. Backend bật `ValidationPipe` toàn cục để validate DTO, tự transform kiểu dữ liệu và chặn field lạ.
3. Swagger được mount tại `/api`.
4. Server REST lắng nghe port từ biến môi trường `PORT`, mặc định `3000`.
5. Nếu port bị bận, hàm `listenWithPortFallback` thử các port tiếp theo tối đa 10 lần.

`AppModule` tại `dadn-server/backend/src/app.module.ts` import các module chính:

- `ConfigModule`: đọc và validate cấu hình.
- `MongooseModule`: kết nối MongoDB, mặc định `mongodb://127.0.0.1:27017/dadn`.
- `EventChainingModule`: xử lý state machine tưới cây.
- `DeviceIngestModule`: nhận, chuẩn hóa và lưu dữ liệu thiết bị.
- `WebTransportModule`: mở server WebTransport HTTP/3 cho gateway/thiết bị.

## 3. ESP32 đọc cảm biến và phát telemetry

Firmware bắt đầu ở `dadn-server/iot/src/main.cpp`.

1. `setup()` mở Serial baud `115200`.
2. Firmware tạo 2 FreeRTOS task:
   - `TaskReadSensors`: đọc cảm biến, cập nhật LCD, quản lý timer tưới/recovery.
   - `TaskSerialGateway`: gửi telemetry qua Serial và nhận command từ gateway.
3. `loop()` tự xóa task loop chính vì logic chạy trong FreeRTOS task.

Trong `dadn-server/iot/src/sensor_task.cpp`:

1. Hệ thống init DHT20, soil sensor, light sensor, pump relay và LCD.
2. Mỗi giây task kiểm tra timer nội bộ.
3. Cứ 5 giây task đọc lại các cảm biến:
   - nhiệt độ/độ ẩm không khí,
   - độ ẩm đất,
   - ánh sáng.
4. Nếu timer tưới hết và bơm đang bật, firmware tắt bơm và gửi confirm `"WATERING done"`.
5. Nếu timer recovery hết, firmware gửi confirm `"RECOVERY done"`.

Trong `dadn-server/iot/src/serial_gateway_task.cpp`:

1. `NODE_ID` mặc định là `node_01`.
2. Cứ 2 giây firmware gọi `publish_telemetry()`.
3. Telemetry chỉ được gửi khi thiết bị không ở trạng thái đang bơm hoặc recovery.
4. JSON telemetry gồm:
   - `type: "telemetry"`,
   - `nodeId/deviceId`,
   - `moisture/soilMoisture`,
   - `light`,
   - `temperature`,
   - `humidity`,
   - `timestampMs`.
5. Firmware cũng đọc từng dòng JSON từ Serial để nhận:
   - `command`: lệnh `start_pump`, `stop_pump`, `recover`,
   - `state_snapshot`: snapshot để đồng bộ lại trạng thái sau reconnect.

## 4. Edge gateway nối Serial với WebTransport

Script gateway nằm ở `dadn-server/backend/scripts/edge-gateway.ts`.

Gateway đóng vai trò cầu nối giữa ESP32 Serial JSON và backend WebTransport binary/protobuf-like message.

Khi gateway chạy:

1. Mở Serial port, mặc định `COM3`, baud `115200`.
2. Kết nối WebTransport tới backend, mặc định:

```text
https://127.0.0.1:4433/iot?nodeId=node_01
```

3. Sau khi kết nối, gateway gửi `state_sync_request` qua bidirectional stream.
4. Backend trả về `state_snapshot`.
5. Gateway ghi snapshot đó xuống ESP32 qua Serial.
6. Chỉ sau khi StateSync hoàn tất, gateway mới mở khóa gửi telemetry.

Khi ESP32 gửi telemetry:

1. Gateway parse JSON từ Serial.
2. Nếu message có `type: "telemetry"`, gateway kiểm tra đủ `moisture` và `light`.
3. Gateway tăng `localTelemetrySeq`.
4. Gateway encode message `payloadType: "telemetry"`.
5. Gateway gửi telemetry qua WebTransport datagram.

Khi backend gửi command:

1. Gateway đọc incoming bidirectional stream.
2. Nếu payload là `command`, gateway lưu `lastCommandId`.
3. Gateway ghi JSON command xuống ESP32 qua Serial:

```json
{
  "type": "command",
  "nodeId": "node_01",
  "commandId": "...",
  "action": "start_pump",
  "duration_sec": 30,
  "durationSeconds": 30
}
```

4. ESP32 thực thi command và gửi ACK lại qua Serial.
5. Gateway encode ACK và gửi về backend trên stream tương ứng.

## 5. Backend nhận WebTransport

WebTransport server nằm ở `dadn-server/backend/src/modules/webtransport/webtransport.server.ts`.

Khi module khởi động:

1. Nếu cấu hình `webTransport.enabled` tắt, server không chạy WebTransport.
2. Nếu bật, backend đọc certificate/key.
3. Backend mở HTTP/3 WebTransport server ở host/port cấu hình.
4. Backend chỉ chấp nhận path bắt đầu bằng `/iot`.
5. Backend lấy `nodeId` từ query `nodeId` hoặc `deviceId`.
6. Session được đăng ký vào `WebTransportSessionRegistry` để các module khác gửi command về đúng thiết bị.

Backend đọc 2 loại luồng:

- Datagram: dùng cho telemetry nhanh, không cần reliable.
- Bidirectional stream: dùng cho state sync, ACK, heartbeat và command response.

Khi nhận datagram telemetry:

1. Decode `IoTMessage`.
2. Kiểm tra `payloadType` phải là `telemetry`.
3. Gọi `DeviceIngestService.handleTransportTelemetry`.
4. Payload được đổi thành các topic nội bộ:
   - `webtransport/{deviceId}/sensors/soil_moisture`,
   - `webtransport/{deviceId}/sensors/light`.

Khi nhận bidirectional stream:

1. Nếu payload là `state_sync_request`, backend gọi `EventChainingService.synchronizeState` và trả `state_snapshot`.
2. Nếu payload là `ack`, backend gọi `DeviceCommandService.registerAck` và `DeviceIngestService.handleTransportAck`.
3. Nếu payload là `heartbeat`, backend chỉ log debug.

## 6. DeviceIngestService chuẩn hóa và lưu sensor

Logic ingest nằm ở `dadn-server/backend/src/modules/device-ingest/device-ingest.service.ts`.

Luồng chính:

1. `handleTransportTelemetry` nhận payload từ WebTransport.
2. Service tách dữ liệu thành từng sensor topic.
3. `handleSensorTopic` parse topic bằng regex:

```text
webtransport/{nodeId}/sensors/{sensor}
```

4. Payload được normalize thành object.
5. Field `value` phải là số.
6. Timestamp được resolve từ payload hoặc thời gian hiện tại.
7. Sensor reading được lưu vào MongoDB collection `sensor_readings`.

Schema `sensor_readings` nằm ở `dadn-server/backend/src/modules/device-ingest/schemas/sensor-reading.schema.ts`.

Mỗi reading gồm:

- `topic`,
- `value`,
- `moisture` hoặc `light` nếu map được,
- `timestamp`,
- `meta.farmId`,
- `meta.nodeId`,
- `meta.sourceType`,
- `meta.sensor`,
- `raw`.

Sau khi lưu sensor, service gọi `bridgeSensorToEventChaining`.

## 7. Bridge từ sensor sang event-chaining

Event-chaining cần cả `moisture` và `light` để quyết định tưới. Vì telemetry từ transport được tách thành 2 topic, backend cần cache tạm.

Trong `bridgeSensorToEventChaining`:

1. Sensor key được map về key event-chaining:
   - soil moisture -> `moisture`,
   - light -> `light`.
2. Backend lưu giá trị mới nhất vào `latestSensorByNode`.
3. Nếu mới có 1 trong 2 giá trị, backend chờ tiếp.
4. Khi đã có đủ `moisture` và `light`, backend xóa cache cho node đó.
5. Backend gọi:

```ts
eventChainingService.processSensorData({
  deviceId: nodeId,
  topic,
  moisture,
  light,
  seq: telemetrySeq,
});
```

## 8. Event-chaining state machine

Logic chính nằm ở `dadn-server/backend/src/modules/event-chaining/event-chaining.service.ts`.

State machine có 3 trạng thái:

- `MONITORING`: đang theo dõi cảm biến.
- `WATERING`: đang tưới.
- `RECOVERY`: chờ cảm biến ổn định sau tưới.

Ngưỡng và thời lượng hiện tại trong code nằm ở `dadn-server/backend/src/modules/event-chaining/constants/event-chaining.constant.ts`:

- `MONITOR_MOISTURE_THRESHOLD = 20`.
- `MONITOR_LIGHT_THRESHOLD = 500`.
- `WATERING_DURATION_MS = ms('15s')`.
- `RECOVER_DURATION_MS = ms('10s')`.

Lưu ý: timing demo hiện tại là WATERING 15 giây và RECOVERY 10 giây. Timing gốc trong patent có thể dài hơn, ví dụ WATERING 300 giây và RECOVERY 120 giây.

Khi `processSensorData` chạy:

1. Tạo `traceId`.
2. Emit event `SENSOR_RECEIVED` vào EventBus.
3. Lấy hoặc tạo document `device_states` cho `deviceId`.
4. Cập nhật `lastTelemetrySeq`.
5. Gọi `decideFromSensor`.
6. Persist state mới vào MongoDB.
7. Tạo record trong `event_logs`.
8. Emit `SENSOR_STORED`.
9. Emit `CHAIN_STATE_CHANGED`.
10. Gọi `emitActuatorAndRealtimeEvents` để phát realtime và gửi command nếu cần.

Quy tắc quyết định trong `decideFromSensor`:

1. Nếu đang `WATERING` và chưa hết giờ:
   - giữ `WATERING`,
   - action `none`.
2. Nếu đang `WATERING` và đã hết giờ:
   - chuyển sang `RECOVERY`,
   - action `stop_pump`.
3. Nếu đang `RECOVERY` và chưa hết giờ:
   - giữ `RECOVERY`,
   - action `none`.
4. Nếu đang `RECOVERY` và đã hết giờ:
   - chuyển về `MONITORING`,
   - action `none`.
5. Nếu đang `MONITORING` và `moisture < 20` đồng thời `light > 500`:
   - chuyển sang `WATERING`,
   - action `start_pump`.
6. Các trường hợp còn lại:
   - giữ `MONITORING`,
   - action `none`.

## 9. Confirm/ACK từ thiết bị quay về backend

Có 2 lớp xác nhận:

- ACK command transport: thiết bị/gateway xác nhận đã nhận và xử lý command.
- Confirm watering/recovery: firmware báo đã hoàn tất timer nội bộ, ví dụ `"WATERING done"` hoặc `"RECOVERY done"`.

Khi ESP32 nhận command:

1. `start_pump`: bật bơm, set timer, gửi ACK `pump_on`.
2. `stop_pump`: tắt bơm, gửi ACK `WATERING done`.
3. `recover`: tắt bơm, set recovery timer, gửi ACK thường `ACK`; confirm nghiệp vụ chỉ gửi khi timer recovery hết.

Khi timer trong firmware hết:

1. Nếu vừa tưới xong, firmware tắt bơm và gọi `publish_confirm("WATERING done")`.
2. Nếu vừa recovery xong, firmware gọi `publish_confirm("RECOVERY done")`.
3. Gateway forward ACK/confirm về backend qua WebTransport stream.
4. Backend nhận ACK trong `readBidirectionalStreams`.
5. `DeviceCommandService.registerAck` giải quyết pending ACK theo `commandId`.
6. `DeviceIngestService.handleTransportAck` ghi system log.

Ngoài flow WebTransport ACK, `DeviceIngestService` cũng có handler cho topic confirm dạng:

```text
webtransport/{nodeId}/sensors/confirm
```

Handler này gọi `EventChainingService.confirmWatering`, từ đó:

- nếu đang `WATERING` và confirm là `WATERING done`, chuyển sang `RECOVERY`,
- nếu đang `WATERING` nhưng nhận `RECOVERY done` sớm, bỏ qua và tiếp tục `WATERING`,
- nếu đang `RECOVERY` và confirm là `RECOVERY done`, chuyển sang `MONITORING`,
- nếu đang `RECOVERY` nhưng nhận `WATERING done` trễ, bỏ qua và tiếp tục `RECOVERY`,
- nếu đang `MONITORING`, không đổi state.

## 10. Backend gửi command điều khiển bơm

Command service nằm ở `dadn-server/backend/src/modules/device-transport/device-command.service.ts`.

Khi event-chaining quyết định action cần tác động thiết bị:

1. Backend tìm WebTransport session của `deviceId` trong `WebTransportSessionRegistry`.
2. Nếu thiết bị offline, command bị skip và backend log warn.
3. Nếu online, backend tạo `commandId` bằng UUID.
4. Backend lưu `latestCommandIdByNode`.
5. Backend gửi command qua bidirectional stream.
6. Backend chờ ACK tối đa 3000ms.
7. Nếu ACK fail/timeout, backend retry tối đa 3 lần.
8. Nếu vẫn fail, backend log `ACTUATOR_COMMAND_FAILED`.

Command gửi xuống thiết bị có dạng logic:

- `start_pump`: bật bơm, kèm `durationSec`.
- `stop_pump`: tắt bơm.
- `recover`: đưa thiết bị vào recovery timer.

## 11. Database collections quan trọng

### `sensor_readings`

Lưu từng giá trị sensor sau khi ingest. Đây là dữ liệu lịch sử cảm biến.

Được đọc qua API:

```text
GET /device/sensors/history
```

### `device_states`

Lưu state hiện tại của từng thiết bị.

Các field quan trọng:

- `deviceId`,
- `state`,
- `stateStartedAt`,
- `wateringEndsAt`,
- `recoverEndsAt`,
- `latestCommandId`,
- `lastTelemetrySeq`,
- `updatedAt`.

Được đọc qua API:

```text
GET /state/:deviceId
```

### `event_logs`

Lưu từng quyết định của event-chaining.

Các field quan trọng:

- `deviceId`,
- `topic`,
- `moisture`,
- `light`,
- `state`,
- `action`,
- `timestamp`,
- `metadata.traceId`,
- `metadata.trigger`,
- `metadata.telemetrySeq`,
- `metadata.durationSeconds`.

Được đọc qua API:

```text
GET /event-logs
```

### System logs

Backend có log hệ thống cho ingest/command/error.

Được đọc qua API:

```text
GET /device/system/logs
```

## 12. Realtime/WebSocket flow

Gateway realtime nằm ở `dadn-server/backend/src/modules/event-chaining/event-chaining.gateway.ts`.

Backend mở WebSocket namespace:

```text
/events
```

Khi state thay đổi hoặc event-chaining xử lý xong:

1. Backend emit `state_change` cho mọi payload.
2. Nếu action là `start_pump`, backend emit thêm `event_update`.
3. Nếu action là `stop_pump`, backend emit thêm `pump_stopped`.
4. Nếu state là `MONITORING`, backend emit thêm `monitoring`.

Payload realtime gồm:

- `deviceId`,
- `state`,
- `action`,
- `durationSeconds`,
- `timestamp`.

## 13. REST API hiện có

Các endpoint chính:

- `GET /`: health check, trả `"Server is runnning"`.
- `GET /state/:deviceId`: lấy snapshot state hiện tại.
- `GET /event-logs`: lấy lịch sử event-chaining.
- `GET /device/sensors/history`: lấy lịch sử cảm biến.
- `GET /device/irrigation/status`: lấy trạng thái/sự kiện tưới gần nhất.
- `GET /device/system/logs`: lấy system logs.
- `/api`: Swagger UI.

## 14. Frontend flow hiện tại

Frontend bắt đầu ở `dadn-frontend/frontend/src/main.tsx`, render `App`, rồi `App` dùng React Router tại `dadn-frontend/frontend/src/app/routes.tsx`.

Hiện chỉ có 1 route:

```text
/
```

Route này render `Root` tại `dadn-frontend/frontend/src/app/Root.tsx`.

Trong `Root`:

1. State `selectedTab` quyết định tab đang mở:
   - `monitoring`,
   - `watering`,
   - `recovering`.
2. State `sidebarActive` quyết định sidebar đang chọn dashboard hay logs.
3. Các giá trị sensor như `temperature`, `humidity`, `soilMoisture`, `lightLevel`, `vitality` được lưu trong React state.
4. `useEffect` chạy interval mỗi 2 giây để mô phỏng sensor bằng `randomWalk`.
5. `wateringMode` được tính đơn giản từ frontend:

```ts
soilMoisture < 45 ? "watering" : "monitoring"
```

6. Dựa trên tab/sidebar, `Root` render:
   - `MonitoringView`,
   - `WateringView`,
   - `RecoveringView`,
   - `LogView`.

Các view nhận props từ `Root` rồi truyền xuống component con:

- `MonitoringView`: system status, soil hydration, light intensity, emergency pump control.
- `WateringView`: gần giống monitoring nhưng đặt trong tab watering.
- `RecoveringView`: timer recovery, soil hydration, light intensity, vitality chart.
- `LogView`: activity timeline, chart 24h, sensor metrics.

Điểm quan trọng: frontend hiện chưa gọi các endpoint backend ở trên và cũng chưa subscribe WebSocket `/events`. Dữ liệu hiển thị đang là dữ liệu giả lập trong browser.

## 15. Flow mẫu khi đất khô và đủ sáng

Ví dụ node `node_01` gửi telemetry:

```json
{
  "type": "telemetry",
  "nodeId": "node_01",
  "soilMoisture": 15,
  "light": 900,
  "temperature": 25,
  "humidity": 60
}
```

Luồng xử lý:

1. ESP32 gửi JSON qua Serial.
2. Gateway nhận Serial, encode telemetry, gửi WebTransport datagram.
3. Backend WebTransport decode datagram.
4. `DeviceIngestService` tách thành soil moisture topic và light topic.
5. Backend lưu 2 record vào `sensor_readings`.
6. Backend cache đến khi có đủ `moisture = 15` và `light = 900`.
7. `EventChainingService.processSensorData` được gọi.
8. State hiện tại là `MONITORING`.
9. Điều kiện `moisture < 20` và `light > 500` đúng.
10. Backend chuyển state sang `WATERING`.
11. Backend lưu `device_states`.
12. Backend ghi `event_logs` với action `start_pump`.
13. Backend phát WebSocket `state_change` và `event_update`.
14. Backend gửi command `start_pump` duration 15 giây qua WebTransport.
15. Gateway nhận command và ghi JSON xuống ESP32.
16. ESP32 bật relay bơm, set timer 15 giây, gửi ACK `pump_on`.
17. Gateway forward ACK về backend.
18. Backend nhận ACK và hoàn tất pending command.
19. Khi timer trên ESP32 hết, ESP32 tắt bơm và gửi confirm/ACK `"WATERING done"`.
20. Backend chuyển `WATERING -> RECOVERY`, phát command `recover` kèm duration recovery.
21. Thiết bị ACK ngay bằng `ACK`, giữ timer recovery.
22. Khi timer recovery hết, thiết bị gửi confirm/ACK `"RECOVERY done"`.
23. Backend chuyển `RECOVERY -> MONITORING`.

Nếu `"WATERING done"` tới trễ sau khi backend đã vào `RECOVERY`, backend bỏ qua confirm đó và tiếp tục chờ `"RECOVERY done"` để tránh đóng RECOVERY sớm.

## 16. Flow mẫu khi backend/gateway reconnect

StateSync được dùng để tránh thiết bị và backend lệch trạng thái sau mất kết nối.

1. Gateway reconnect WebTransport.
2. Gateway gửi `state_sync_request` gồm:
   - `lastSeenSeq`,
   - `lastCommandId`.
3. Backend gọi `EventChainingService.synchronizeState`.
4. Backend lấy snapshot hiện tại từ `device_states`.
5. Nếu gateway báo `lastSeenSeq` thấp hơn server, backend log cảnh báo telemetry gap.
6. Nếu `lastCommandId` lệch với command mới nhất backend biết, backend log cảnh báo command mismatch.
7. Backend trả về `state_snapshot` gồm:
   - `state`,
   - `remainingSeconds`,
   - `latestCommandId`.
8. Gateway ghi snapshot xuống ESP32.
9. ESP32 áp dụng:
   - `WATERING`: bật bơm và chạy timer còn lại,
   - `RECOVERY`: tắt bơm và chạy recovery timer còn lại,
   - `MONITORING`: tắt bơm, clear timer.
10. Gateway mới unlock telemetry sau khi StateSync xong.

## 17. Các file nên đọc khi muốn lần flow

- Firmware entry: `dadn-server/iot/src/main.cpp`.
- Firmware đọc sensor/timer: `dadn-server/iot/src/sensor_task.cpp`.
- Firmware Serial protocol: `dadn-server/iot/src/serial_gateway_task.cpp`.
- Edge gateway Serial/WebTransport bridge: `dadn-server/backend/scripts/edge-gateway.ts`.
- Backend entry: `dadn-server/backend/src/main.ts`.
- Backend module wiring: `dadn-server/backend/src/app.module.ts`.
- WebTransport server: `dadn-server/backend/src/modules/webtransport/webtransport.server.ts`.
- Ingest service: `dadn-server/backend/src/modules/device-ingest/device-ingest.service.ts`.
- Event-chaining service: `dadn-server/backend/src/modules/event-chaining/event-chaining.service.ts`.
- Event-chaining constants: `dadn-server/backend/src/modules/event-chaining/constants/event-chaining.constant.ts`.
- Command service: `dadn-server/backend/src/modules/device-transport/device-command.service.ts`.
- WebSocket gateway: `dadn-server/backend/src/modules/event-chaining/event-chaining.gateway.ts`.
- Frontend root state: `dadn-frontend/frontend/src/app/Root.tsx`.
- Frontend views: `dadn-frontend/frontend/src/app/views`.
