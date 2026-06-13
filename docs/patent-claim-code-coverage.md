# Patent claim coverage by current code

Nguồn claim: `/Users/goldenowl/Downloads/DADN_patent_v2.docx`.

Mục tiêu của file này là đối chiếu từng claim trong tài liệu patent với code hiện tại trong repo. Trạng thái được chia làm:

- `Đạt`: có implementation rõ trong code.
- `Đạt một phần`: có implementation cho phần lõi, nhưng còn thiếu một hoặc vài chi tiết claim.
- `Chưa có bằng chứng code`: claim mô tả cơ chế chưa thấy implementation trực tiếp trong repo.

## Tóm tắt nhanh

| Claim | Nội dung chính | Trạng thái |
|---|---|---|
| Claim 1 | Hệ thống IoT nông nghiệp dùng HTTP/3/UDP trực tiếp, dual-channel, state sync | Đạt một phần |
| Claim 2 | Phương pháp truyền thông HTTP/3, datagram telemetry, reliable control, StateSync trước telemetry | Đạt một phần |
| Claim 3 | TLS session ticket / PSK / 0-RTT hoặc 1-RTT reconnect | Chưa có bằng chứng code |
| Claim 4 | State machine MONITORING -> WATERING -> RECOVERY -> MONITORING | Đạt một phần |
| Claim 5 | ACK, retry, commandId, idempotency | Đạt |
| Claim 6 | StateSync khi reconnect, snapshot gồm state/remaining/latestCommandId | Đạt |
| Claim 7 | Application-layer framing kiểu Protobuf/IoTMessage envelope | Đạt một phần |

## Claim 1 - Hệ thống IoT dùng HTTP/3/UDP trực tiếp, không broker, dual-channel, StateSync

### Claim tóm tắt

Hệ thống bao gồm IoT node, IoT gateway và backend server. Gateway và backend thiết lập phiên HTTP/3 trực tiếp trên UDP, không qua broker. Trong cùng phiên có hai kênh độc lập:

- telemetry qua datagram để giảm độ trễ;
- command/ACK/state event qua reliable bidirectional stream;
- có StateSync sau reconnect trước khi telemetry tiếp tục.

### Code chứng minh

| Thành phần claim | Bằng chứng code |
|---|---|
| Backend HTTP/3/WebTransport server | `dadn-server/backend/src/modules/webtransport/webtransport.server.ts:70-90` import `@fails-components/webtransport`, load HTTP/3 transport quiche, tạo `Http3Server` với host/port/cert/key. |
| Không dùng broker trung gian | Code WebTransport nhận session trực tiếp ở `/iot`, không có MQTT broker trong path runtime chính: `webtransport.server.ts:92-104`, `webtransport.server.ts:120-141`. |
| Session định danh bằng `nodeId`/`deviceId` | `webtransport.server.ts:145-156` lấy `nodeId` hoặc `deviceId` từ query của session. |
| Telemetry datagram | `webtransport.server.ts:159-194` đọc `session.datagrams.readable`, chỉ nhận payload `telemetry`, rồi đẩy sang ingest. |
| Reliable bidirectional stream cho control/ACK/StateSync | `webtransport.server.ts:203-249` đọc `incomingBidirectionalStreams`, xử lý `state_sync_request`, `ack`, `heartbeat`. |
| Gateway HTTP/3 client trực tiếp | `dadn-server/backend/scripts/edge-gateway.ts:358-369` tạo `WebTransport(webTransportUrl, ...)` và lấy datagram writer. |
| Gateway gửi telemetry sau StateSync | `edge-gateway.ts:327-340` connect, `performStateSync`, sau đó mới set `telemetryUnlocked = true`. |
| StateSync request/snapshot | `edge-gateway.ts:372-411` gửi `state_sync_request` gồm `lastSeenSeq`, `lastCommandId`, nhận `state_snapshot` rồi ghi xuống ESP32. |

### Đánh giá

`Đạt một phần`.

Phần lõi của claim đã có: HTTP/3/WebTransport trực tiếp, datagram telemetry, reliable stream cho command/ACK/StateSync, không có broker runtime trung gian. Tuy nhiên claim nói “HTTP/3 CONNECT stream” và “xác thực nguồn gốc/bối cảnh bảo mật xuyên suốt”; code dùng WebTransport library và certificate fingerprint, nhưng chưa có logic xác thực ứng dụng riêng ngoài `nodeId` query và TLS certificate.

## Claim 2 - Phương pháp truyền thông: HTTP/3 direct, telemetry datagram, control stream, reconnect StateSync, ưu tiên control

### Claim tóm tắt

Gateway thiết lập HTTP/3 trực tiếp với backend, mở hai kênh song song: telemetry datagram và control reliable stream. Khi reconnect, gateway gửi StateSyncRequest gồm `nodeId`, `lastSeenSeq`, `lastCommandId`, nhận StateSnapshot, áp dụng trạng thái node, rồi mới tiếp tục telemetry.

### Code chứng minh

| Thành phần claim | Bằng chứng code |
|---|---|
| Direct HTTP/3 client | `edge-gateway.ts:358-369`. |
| Telemetry datagram theo chu kỳ | `edge-gateway.ts:255-291` encode payload `telemetry` và ghi qua `activeTransport.datagramWriter.write(encoded)`. |
| Control stream | `edge-gateway.ts:414-449` đọc incoming bidirectional streams, decode command, forward xuống ESP32 qua Serial. |
| ACK qua stream | `edge-gateway.ts:295-325` encode ACK và ghi qua writer của stream hiện có hoặc stream mới. |
| StateSync sau reconnect | `edge-gateway.ts:327-340`, `edge-gateway.ts:372-411`. |
| StateSync gồm `lastSeenSeq`, `lastCommandId` | `edge-gateway.ts:376-385`. |
| Snapshot gồm state, remainingSeconds, latestCommandId | `edge-gateway.ts:402-408`; backend tạo snapshot tại `dadn-server/backend/src/modules/webtransport/webtransport.server.ts:279-306`. |
| Backend cảnh báo telemetry gap / command mismatch | `dadn-server/backend/src/modules/event-chaining/event-chaining.service.ts:274-303`. |
| Telemetry chỉ unlock sau StateSync | `edge-gateway.ts:255-258`, `edge-gateway.ts:327-340`. |

### Đánh giá

`Đạt một phần`.

StateSync và dual-channel đã rõ. Phần “kênh điều khiển được ưu tiên xử lý khi mạng suy giảm” chưa có scheduler/prioritizer riêng trong code. Hiện kiến trúc hỗ trợ ưu tiên tự nhiên vì telemetry đi datagram không reliable còn command đi reliable stream, nhưng chưa có cơ chế đo suy giảm mạng rồi giảm tần suất/drop telemetry để dồn băng thông.

## Claim 3 - TLS session ticket / PSK / 0-RTT hoặc 1-RTT reconnect

### Claim tóm tắt

Backend gửi TLS session ticket/PSK sau handshake, gateway/backend lưu thông tin bảo mật phiên và tái sử dụng ở lần kết nối sau để thực hiện 0-RTT hoặc 1-RTT. Sau reconnect, gateway gửi StateSyncRequest trước telemetry.

### Code chứng minh

| Thành phần claim | Bằng chứng code |
|---|---|
| Có TLS certificate/fingerprint | Backend đọc cert/key tại `webtransport.server.ts:73-89`; gateway trust certificate hash tại `edge-gateway.ts:171-184`. |
| Có reconnect + StateSync sau reconnect | `edge-gateway.ts:327-355`, `edge-gateway.ts:372-411`. |

### Khoảng trống

Không thấy code quản lý TLS session ticket, PSK, resumption master secret, 0-RTT early data, hoặc API rõ ràng truyền `session ticket` giữa backend và gateway.

### Đánh giá

`Chưa có bằng chứng code`.

Repo hiện có TLS/certificate và reconnect StateSync, nhưng chưa có implementation claim về TLS session ticket / PSK / 0-RTT.

## Claim 4 - State machine tuần tự MONITORING -> WATERING -> RECOVERY -> MONITORING

### Claim tóm tắt

Backend có state manager gồm ba trạng thái bắt buộc: MONITORING, WATERING, RECOVERY. MONITORING nhận sensor moisture/light định kỳ, rule engine trigger khi moisture thấp hơn ngưỡng và light vượt ngưỡng. WATERING phát command `start_pump`, duy trì trong duration hoặc đến ACK. Sau tưới chuyển RECOVERY, duy trì recovery duration rồi quay MONITORING.

### Code chứng minh

| Thành phần claim | Bằng chứng code |
|---|---|
| Enum state bắt buộc | `dadn-server/backend/src/schemas/device-state.schema.ts:4-8`. |
| Persist state theo device | `device-state.schema.ts:12-43` có `deviceId`, `state`, `stateStartedAt`, `wateringEndsAt`, `recoverEndsAt`, `latestCommandId`, `lastTelemetrySeq`. |
| Threshold moisture/light | `dadn-server/backend/src/modules/event-chaining/constants/event-chaining.constant.ts` định nghĩa `MONITOR_MOISTURE_THRESHOLD`, `MONITOR_LIGHT_THRESHOLD`, `WATERING_DURATION_MS`, `RECOVER_DURATION_MS`. |
| Sensor pipeline vào state machine | `event-chaining.service.ts:71-95` nhận `moisture`, `light`, `telemetrySeq`; `device-ingest.service.ts:290-296` bridge sensor sang event-chaining. |
| MONITORING -> WATERING rule | `event-chaining.service.ts:383-392` nếu `moisture < threshold` và `light > threshold` thì action `start_pump`. |
| WATERING giữ state khi chưa hết giờ | `event-chaining.service.ts:337-350`. |
| WATERING timeout -> RECOVERY / `stop_pump` | `event-chaining.service.ts:352-357`. |
| RECOVERY giữ state khi chưa hết giờ | `event-chaining.service.ts:360-372`. |
| RECOVERY hết giờ -> MONITORING | `event-chaining.service.ts:375-380`. |
| Confirm từ thiết bị | `event-chaining.service.ts:98-112`, `event-chaining.service.ts:403-429`. |
| Emit command xuống thiết bị | `event-chaining.service.ts:547-593` gọi `DeviceCommandService.sendControlCommand` cho `start_pump`, `stop_pump`, `recover`. |
| Log event và realtime frontend | `event-chaining.service.ts:175-213`, `event-chaining.service.ts:595-614`. |

### Đánh giá

`Đạt một phần`.

State machine lõi đã đạt. Điểm cần lưu ý:

- Code hiện dùng duration demo 15s/10s thay vì ví dụ patent 300s/120s.
- Flow timeout có `stop_pump`; flow confirm mới hơn chuyển WATERING -> RECOVERY bằng action `recover`. Claim mô tả có cả confirm và stop, nên phần semantics cơ bản đạt nhưng tên action trong confirm path không hoàn toàn giống câu claim.

## Claim 5 - ACK, retry, commandId, idempotency

### Claim tóm tắt

Backend gán `commandId` duy nhất cho mỗi command. Node lưu `lastCommandId`, bỏ qua lệnh trùng nhưng vẫn ACK. Backend chờ ACK, retry giới hạn, đánh dấu lỗi khi quá số lần retry.

### Code chứng minh

| Thành phần claim | Bằng chứng code |
|---|---|
| Backend tạo commandId duy nhất | `dadn-server/backend/src/modules/device-transport/device-command.service.ts:235-246` dùng `randomUUID()`. |
| Backend lưu latest commandId | `device-command.service.ts:44-46`, `event-chaining.service.ts:531-544`. |
| Gửi command qua reliable stream | `device-command.service.ts:112-138`. |
| Chờ ACK + retry tối đa 3 lần | `device-command.service.ts:23-24`, `device-command.service.ts:48-87`. |
| ACK timeout 3000ms | `device-command.service.ts:195-232`. |
| Validate ACK commandId/nodeId | `device-command.service.ts:89-106`, `device-command.service.ts:161-175`. |
| Mark failed khi quá retry | `device-command.service.ts:75-86`, `device-command.service.ts:258-262`. |
| Node/firmware lưu lastCommandId | `dadn-server/iot/src/serial_gateway_task.cpp:10-11`, `serial_gateway_task.cpp:101-107`. |
| Node bỏ qua command trùng nhưng vẫn ACK | `serial_gateway_task.cpp:101-103`. |
| Node ACK command | `serial_gateway_task.cpp:30-45`, `serial_gateway_task.cpp:108-126`. |
| Mock gateway cũng mô phỏng idempotency | `dadn-server/backend/scripts/mock-gateway.ts:634-650` detect duplicate và chỉ ACK lại. |

### Đánh giá

`Đạt`.

Backend có UUID commandId, pending ACK, timeout, retry 3 lần, failed log. Firmware và mock có lastCommandId để bỏ qua lệnh trùng và vẫn ACK.

## Claim 6 - StateSync khi thiết lập lại phiên HTTP/3

### Claim tóm tắt

Sau reconnect, gateway mở reliable stream, gửi StateSyncRequest gồm `nodeId`, `lastSeenSeq`, `lastCommandId`; backend truy xuất DB và trả StateSnapshot gồm state hiện tại, remaining time và latest command id. Gateway áp dụng snapshot xuống node; telemetry chỉ tiếp tục sau reconciliation.

### Code chứng minh

| Thành phần claim | Bằng chứng code |
|---|---|
| Gateway reconnect loop | `edge-gateway.ts:327-355`. |
| Gateway gửi StateSyncRequest qua stream | `edge-gateway.ts:372-390`. |
| Request gồm `nodeId`, `lastSeenSeq`, `lastCommandId` | `edge-gateway.ts:376-385`. |
| Backend nhận `state_sync_request` | `webtransport.server.ts:219-225`. |
| Backend tạo snapshot từ state DB | `event-chaining.service.ts:218-271`, `event-chaining.service.ts:274-303`. |
| Backend trả `state_snapshot` gồm state, remainingSeconds, latestCommandId | `webtransport.server.ts:279-306`. |
| Gateway ghi snapshot xuống ESP32 | `edge-gateway.ts:402-408`. |
| ESP32 áp dụng snapshot WATERING/RECOVERY/MONITORING | `dadn-server/iot/src/serial_gateway_task.cpp:129-160`. |
| Telemetry bị chặn trước StateSync | `edge-gateway.ts:255-258`, `edge-gateway.ts:336-340`. |

### Đánh giá

`Đạt`.

Flow StateSync đúng claim: request, snapshot, remaining time, latest command id, áp dụng xuống node, và chỉ unlock telemetry sau khi sync.

## Claim 7 - Application-layer framing / IoTMessage envelope / Protobuf-like payload routing

### Claim tóm tắt

Toàn bộ message trên datagram và reliable stream được đóng gói bằng IoTMessage envelope có timestamp, nodeId và oneof payload: Telemetry, Command, Ack, Heartbeat, StateSyncRequest, StateSnapshot. Telemetry route qua datagram; command/ack/heartbeat/snapshot route qua reliable stream. Command/Ack có commandId, action, duration.

### Code chứng minh

| Thành phần claim | Bằng chứng code |
|---|---|
| IoTMessage union/envelope | `dadn-server/backend/src/modules/webtransport/iot-message.codec.ts:3-77`. |
| Envelope có `nodeId`, `timestampUnixMs`, payload type | `iot-message.codec.ts:42-77`, `iot-message.codec.ts:87-115`. |
| Encode/decode dispatch theo payload type | `iot-message.codec.ts:94-113`, `iot-message.codec.ts:134-180`. |
| Telemetry fields seq/soilMoisture/light/temperature/humidity | `iot-message.codec.ts:11-17`, `iot-message.codec.ts:199-238`. |
| Command fields commandId/action/durationSec | `iot-message.codec.ts:19-23`, `iot-message.codec.ts:241-267`. |
| Ack fields commandId/success/state | `iot-message.codec.ts:25-29`, `iot-message.codec.ts:269-295`. |
| StateSyncRequest fields lastSeenSeq/lastCommandId | `iot-message.codec.ts:31-34`, `iot-message.codec.ts:297-321`. |
| StateSnapshot fields state/remainingSeconds/latestCommandId | `iot-message.codec.ts:36-40`, `iot-message.codec.ts:323-353`. |
| Telemetry route qua datagram | `webtransport.server.ts:159-194`; gateway send ở `edge-gateway.ts:255-291`. |
| Command/ACK/StateSync route qua reliable stream | `webtransport.server.ts:203-249`; gateway stream code ở `edge-gateway.ts:295-325`, `edge-gateway.ts:372-449`. |

### Đánh giá

`Đạt một phần`.

Code dùng wire format kiểu Protocol Buffers tự triển khai: field number, wire type, varint, length-delimited, float. Tuy nhiên repo hiện không dùng generated `.proto` runtime trực tiếp trong backend codec. Nếu claim cần “Protocol Buffers” theo nghĩa thư viện/proto-generated strict, nên bổ sung generated codec từ `iot-message.proto`; nếu chấp nhận “Protobuf-compatible application-layer framing” thì phần này đạt.

## Dashboard/API coverage liên quan các claim hệ thống

Claim phần mô tả chi tiết nhắc dashboard/REST API hiển thị trạng thái thời gian thực. Code hiện có:

| Thành phần | Bằng chứng code |
|---|---|
| REST state/sensor/event/irrigation client FE | `dadn-frontend/frontend/src/app/api.ts:91-122`. |
| FE hydrate dashboard từ REST | `dadn-frontend/frontend/src/app/Root.tsx:185-264`. |
| FE subscribe realtime `/events` | `Root.tsx:284-320`. |
| FE khóa tab theo state hiện tại | `Root.tsx:237-239`, `Root.tsx:310-312`, `Root.tsx:335-344`. |
| Backend publish WebSocket state | `event-chaining.service.ts:595-602`; gateway socket emit nằm ở `dadn-server/backend/src/modules/event-chaining/event-chaining.gateway.ts`. |

## Các gap nên xử lý nếu muốn claim coverage mạnh hơn

1. **Claim 3 PSK/0-RTT**: thêm implementation hoặc ít nhất documentation/code path rõ cho session resumption, TLS ticket/PSK và 0-RTT/1-RTT reconnect.
2. **Claim 2 priority under degraded network**: thêm module/logic giảm tần suất telemetry hoặc drop telemetry khi control backlog/latency cao.
3. **Claim 1 authentication/security context**: thêm auth token/mTLS/node credential validation thay vì chỉ `nodeId` query + cert fingerprint.
4. **Claim 7 strict Protobuf**: nếu cần đúng pháp lý hơn, generate TypeScript codec từ `iot-message.proto` và dùng trong backend/gateway thay vì custom manual wire codec.
5. **Claim 4 action naming**: thống nhất flow confirm/timeout nếu muốn claim luôn nói `stop_pump` khi kết thúc WATERING. Hiện timeout path dùng `stop_pump`, confirm path dùng `recover`.

