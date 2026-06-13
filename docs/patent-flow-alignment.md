# Patent flow alignment: timed-cycle và event-chaining

Nguồn đối chiếu: `/Users/goldenowl/Downloads/DADN_patent_v2.docx`.

Tài liệu này ghi lại flow hiện tại đã được chỉnh để khớp với mô tả patent về state machine tuần tự:

```text
MONITORING -> WATERING -> RECOVERY -> MONITORING
```

## Kết luận

Flow hiện tại là hợp lý với patent ở phần event-chaining:

- `MONITORING` nhận telemetry và đánh giá rule.
- Khi `moisture < 20` và `light > 500`, backend chuyển sang `WATERING`.
- Khi thiết bị/mock báo `WATERING done`, backend tự chuyển sang `RECOVERY` và gắn recovery duration.
- Trong `RECOVERY`, hệ thống chờ timer ổn định cảm biến.
- Khi thiết bị/mock báo `RECOVERY done`, backend mới quay về `MONITORING`.

Không dùng `RECOVERY started` như một confirm nghiệp vụ. Nếu backend gửi command `recover` xuống thiết bị để đặt recovery timer, thiết bị chỉ ACK receipt bằng `ACK`; confirm nghiệp vụ duy nhất của recovery là `RECOVERY done`.

## Mapping với patent

Patent mô tả state machine như sau:

> Trạng thái Tưới tiêu được duy trì trong khoảng thời gian xác định trước hoặc cho đến khi nhận được tín hiệu xác nhận từ thiết bị đầu cuối. Sau khi kết thúc trạng thái Tưới tiêu, cỗ máy trạng thái chuyển sang trạng thái Phục hồi và duy trì trong khoảng thời gian ổn định xác định trước trước khi quay lại Giám sát.

Mapping trong code:

| Patent concept | Implementation hiện tại |
|---|---|
| Giám sát `MONITORING` | Backend nhận telemetry qua WebTransport datagram, ingest moisture/light, rồi gọi event-chaining. |
| Rule trigger | `moisture < MONITOR_MOISTURE_THRESHOLD` và `light > MONITOR_LIGHT_THRESHOLD`. |
| Tưới `WATERING` | Backend lưu state `WATERING`, phát command `start_pump` với duration demo 15s. |
| Xác nhận hết tưới | Thiết bị/mock gửi `WATERING done`. |
| Chuyển sang `RECOVERY` | Backend nhận `WATERING done`, gọi `confirmWatering`, chuyển state sang `RECOVERY`, đặt `recoverEndsAt`, và phát command `recover` để thiết bị đặt recovery timer. |
| ACK lệnh recovery | Thiết bị/mock trả `ACK` để backend biết command đã nhận. Đây không phải state confirm. |
| Xác nhận hết recovery | Thiết bị/mock gửi `RECOVERY done` sau recovery duration demo 10s. |
| Quay lại `MONITORING` | Backend chỉ chuyển `RECOVERY -> MONITORING` khi nhận `RECOVERY done` hoặc khi logic timeout recovery được xử lý đúng điểm. |

## Guard chống ACK trễ

Backend hiện guard confirm theo state:

- Nếu đang `WATERING`, chỉ `WATERING done` mới được chuyển sang `RECOVERY`.
- Nếu đang `WATERING` mà nhận `RECOVERY done` sớm, backend bỏ qua.
- Nếu đang `RECOVERY`, chỉ `RECOVERY done` mới được chuyển sang `MONITORING`.
- Nếu đang `RECOVERY` mà nhận `WATERING done` trễ, backend bỏ qua.

Guard này làm flow ổn định khi telemetry timeout và delayed ACK cùng xảy ra gần nhau.

## Điểm khác patent cần ghi chú

Timing hiện tại là demo timing:

- WATERING: 15s.
- RECOVERY: 10s.

Patent có thể mô tả timing dài hơn, ví dụ 300s và 120s. Khác biệt này là cấu hình demo, không làm thay đổi logic state machine.
