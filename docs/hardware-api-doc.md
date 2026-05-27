# Hardware / Edge Gateway Protocol

Theo kiến trúc patent, ESP32/YoloBit không chạy HTTP/3 trực tiếp. Thiết bị chỉ
giao tiếp Serial với Edge Gateway. Edge Gateway giữ WebTransport session với
backend.

## Serial: Device -> Edge Gateway

Telemetry:

```json
{"type":"telemetry","deviceId":"node_01","moisture":42.5,"light":70.2,"temperature":29.1,"humidity":81.0,"timestampMs":123456}
```

ACK:

```json
{"type":"ack","deviceId":"node_01","state":"WATERING done","timestampMs":125000}
```

## Serial: Edge Gateway -> Device

Command:

```json
{"type":"command","commandId":"cmd-1","action":"start_pump","durationSeconds":300}
```

State snapshot:

```json
{"type":"state_snapshot","state":"WATERING","remainingSeconds":120,"lastCommandId":"cmd-1"}
```

## WebTransport: Edge Gateway -> Backend

- Endpoint: `/iot?deviceId=node_01`
- Telemetry: datagram
- Command/ACK/state sync: reliable bidirectional stream

## Supported command actions

- `start_pump`
- `stop_pump`
- `recover`
