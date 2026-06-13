# Kịch bản demo Patent HTTP/3 Smart Agriculture

Tài liệu này dùng cho demo trực tiếp hệ thống Edge Gateway + Backend HTTP/3/WebTransport + ESP32. Mục tiêu là chứng minh đúng các claim cốt lõi của patent: telemetry qua HTTP/3 Datagram, control/ACK/state sync qua reliable bidirectional stream, Protobuf IoTMessage, retry tối đa 3 lần, idempotency tại ESP32, và khôi phục chu kỳ tưới bằng StateSnapshot.

## 1. Chuẩn bị

Thiết bị cần có:

- ESP32/YoloBit đã nạp firmware trong thư mục `iot`.
- Cảm biến độ ẩm đất, cảm biến ánh sáng, relay/máy bơm hoặc LED giả lập relay.
- Laptop Edge Gateway nối ESP32 qua USB/COM.
- Backend chạy MongoDB và WebTransport HTTP/3 trên UDP port `4433`.
- Dây mạng hoặc Wi-Fi của laptop Edge Gateway để thao tác ngắt/kết nối lại.

Biến môi trường backend:

```powershell
cd C:\Users\ADMIN\dadn-server\backend
set MONGO_URI=mongodb://127.0.0.1:27017/dadn
set WEBTRANSPORT_ENABLED=true
set WEBTRANSPORT_HOST=0.0.0.0
set WEBTRANSPORT_PORT=4433
set WEBTRANSPORT_CERT_PATH=./certs/localhost.crt
set WEBTRANSPORT_KEY_PATH=./certs/localhost.key
```

Biến môi trường Edge Gateway:

```powershell
cd C:\Users\ADMIN\dadn-server\backend
set NODE_ID=node_01
set SERIAL_PORT=COM3
set SERIAL_BAUD_RATE=115200
set WEBTRANSPORT_URL=https://127.0.0.1:4433/iot?nodeId=node_01
set WEBTRANSPORT_CERT_PATH=./certs/localhost.crt
```

Lệnh chạy:

```powershell
cd C:\Users\ADMIN\dadn-server\backend
pnpm install
pnpm run webtransport:cert
pnpm run start:dev
```

Mở terminal thứ hai cho Edge Gateway:

```powershell
cd C:\Users\ADMIN\dadn-server\backend
pnpm run start:edge
```

Nếu máy dùng `npm`, thay `pnpm` bằng `npm`.

## 2. Kịch bản 1: Chu kỳ bình thường

Mục tiêu:

- Chứng minh telemetry đi qua Datagram.
- Chứng minh state machine đúng `MONITORING -> WATERING -> RECOVERY -> MONITORING`.
- Chứng minh ngưỡng kích hoạt là độ ẩm đất `< 20` và ánh sáng `> 500`.
- Chứng minh WATERING 15 giây và RECOVERY 10 giây trong cấu hình demo hiện tại.

Ghi chú: timing gốc trong patent là WATERING 300 giây và RECOVERY 120 giây; repo hiện dùng timing rút gọn để demo nhanh.

Thao tác:

1. Khởi động Backend và Edge Gateway.
2. Quan sát log Edge Gateway có dòng `StateSync request sent`, sau đó `telemetry unlocked after StateSync`.
3. Để cảm biến ở điều kiện bình thường: độ ẩm đất cao hơn 20 hoặc ánh sáng thấp hơn 500. Backend phải tiếp tục báo `MONITORING`.
4. Dùng đèn pin chiếu vào cảm biến ánh sáng để giá trị light lớn hơn 500.
5. Che/tách cảm biến độ ẩm đất để giá trị moisture nhỏ hơn 20.
6. Quan sát Edge Gateway in log `[datagram] telemetry seq=... moisture=... light=...`.
7. Quan sát Backend chuyển sang `WATERING`, phát command `start_pump` qua stream.
8. Quan sát ESP32 bật relay/máy bơm một lần và trả ACK có `commandId`.
9. Đợi khoảng 15 giây. Backend phải kết thúc WATERING khi nhận confirm `WATERING done` hoặc khi timer backend hết.
10. Quan sát Backend chuyển sang `RECOVERY` và phát command `recover` trong khoảng 10 giây.
11. Thiết bị/mock ACK nhận lệnh recovery bằng `ACK`; confirm `RECOVERY done` chỉ được gửi khi hết timer recovery.
12. Trong thời gian `RECOVERY`, telemetry không được dùng để kích hoạt chu kỳ tưới mới.
13. Hết khoảng 10 giây recovery, Backend nhận `RECOVERY done` và quay về `MONITORING`.

Điểm cần nói với hội đồng:

- Datagram telemetry có thể mất gói cục bộ nhưng không làm trễ command.
- Command và ACK dùng bidirectional stream nên có thứ tự, có ACK và có retry.
- Command có `commandId`; ESP32 ACK kèm đúng `commandId`.

## 3. Kịch bản 2: Retry và Idempotency

Mục tiêu:

- Chứng minh Backend retry command tối đa 3 lần khi không nhận ACK.
- Chứng minh ESP32 bỏ qua lệnh trùng `commandId` và không tác động relay lần thứ hai.

Cách A: Giả lập mất ACK bằng cách tạm dừng Edge Gateway sau khi command đầu tiên tới ESP32.

1. Chạy Backend và Edge Gateway.
2. Kích hoạt điều kiện `moisture < 20` và `light > 500`.
3. Khi Edge Gateway log command `start_pump` và ESP32 bật relay, dừng terminal Edge Gateway bằng `Ctrl+C` trước khi ACK được gửi lên Backend.
4. Quan sát Backend log timeout và retry command cùng `commandId` tối đa 3 lần.
5. Chạy lại Edge Gateway.
6. Nếu Backend gửi lại command trùng, ESP32 so sánh với `lastCommandId`, không bật relay lại, chỉ gửi ACK `duplicate_ignored`.

Cách B: Test trực tiếp idempotency qua Serial Monitor.

Gửi hai dòng JSON giống nhau xuống ESP32:

```json
{"type":"command","nodeId":"node_01","commandId":"demo-dup-1","action":"start_pump","duration_sec":15,"durationSeconds":15}
{"type":"command","nodeId":"node_01","commandId":"demo-dup-1","action":"start_pump","duration_sec":15,"durationSeconds":15}
```

Kết quả mong đợi:

- Dòng thứ nhất bật relay và ACK `pump_on`.
- Dòng thứ hai không tác động relay, ACK `duplicate_ignored`.
- `commandId` trong ACK vẫn là `demo-dup-1`, giúp Backend dừng retry.

Điểm cần nói với hội đồng:

- Idempotency được thực hiện tại điểm gần relay nhất, trước khi tác động vật lý.
- Lệnh trùng vẫn ACK để Backend không retry vô hạn.

## 4. Kịch bản 3: State Sync sau khi rớt mạng

Mục tiêu:

- Chứng minh khi kết nối HTTP/3 bị gián đoạn, Gateway tạm dừng Datagram telemetry.
- Chứng minh sau reconnect, Gateway gửi `StateSyncRequest(nodeId,lastSeenSeq,lastCommandId)`.
- Chứng minh Backend trả `StateSnapshot(state,remainingSeconds,latestCommandId)`.
- Chứng minh ESP32 tiếp tục tưới phần thời gian còn lại, không reset về 15 giây trong cấu hình demo hiện tại.

Thao tác:

1. Chạy Backend và Edge Gateway.
2. Kích hoạt `WATERING`.
3. Sau khi máy bơm chạy khoảng 5 giây, rút dây mạng hoặc tắt Wi-Fi của laptop Edge Gateway.
4. Quan sát Edge Gateway báo mất kết nối và telemetry bị khóa.
5. Chờ khoảng 10-20 giây, sau đó cắm lại dây mạng hoặc bật Wi-Fi.
6. Quan sát Edge Gateway kết nối lại và in:
   - `StateSync request sent nodeId=node_01 lastSeenSeq=... lastCommandId=...`
   - `snapshot applied state=WATERING remainingSeconds=...`
   - `telemetry unlocked after StateSync`
7. Quan sát ESP32 nhận JSON `state_snapshot`, bật relay nếu snapshot là `WATERING`, đặt `remainingTime` bằng `remainingSeconds`.
8. Nếu bị ngắt ở giây thứ 5, snapshot dự kiến còn xấp xỉ 10 giây trừ đi thời gian backend đã đếm tiếp trong lúc mất mạng.
9. Máy bơm tiếp tục chạy phần thời gian còn lại, không khởi động lại chu kỳ 15 giây từ đầu.
10. Hết thời gian còn lại, ESP32 tắt relay và ACK `WATERING done`; Backend chuyển `RECOVERY`.
11. Sau recovery timer, thiết bị gửi `RECOVERY done`; Backend mới quay về `MONITORING`.

Điểm cần nói với hội đồng:

- StateSync xảy ra trước khi telemetry được mở lại.
- `remainingSeconds` là bằng chứng chu kỳ vật lý được khôi phục theo snapshot của Backend.
- `latestCommandId` giữ tính lũy đẳng sau reconnect.

## 5. Checklist log cần chụp màn hình

- Backend: `WebTransport server listening on 0.0.0.0:4433`.
- Edge Gateway: `StateSync request sent`.
- Edge Gateway: `telemetry unlocked after StateSync`.
- Edge Gateway: `[datagram] telemetry seq=...`.
- Backend: command `start_pump` có `commandId`.
- ESP32: ACK JSON có `commandId`, `success=true`.
- Backend: retry attempt 1, 2, 3 khi không có ACK.
- ESP32: ACK `duplicate_ignored` khi nhận command trùng.
- Edge Gateway: `snapshot applied state=WATERING remainingSeconds=...`.
