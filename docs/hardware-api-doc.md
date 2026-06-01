# Hardware / Edge Gateway Protocol

Theo kiến trúc patent, ESP32/YoloBit không chạy HTTP/3 trực tiếp. Thiết bị chỉ giao tiếp Serial với Edge Gateway. Edge Gateway giữ WebTransport HTTP/3 session với Backend.

## Serial: Device -> Edge Gateway

Telemetry:

```json
{"type":"telemetry","nodeId":"node_01","deviceId":"node_01","moisture":42.5,"soilMoisture":42.5,"light":700.2,"temperature":29.1,"humidity":81.0,"timestampMs":123456}
```

ACK:

```json
{"type":"ack","nodeId":"node_01","deviceId":"node_01","commandId":"cmd-1","success":true,"state":"WATERING done","timestampMs":125000}
```

## Serial: Edge Gateway -> Device

Command:

```json
{"type":"command","nodeId":"node_01","commandId":"cmd-1","action":"start_pump","duration_sec":300,"durationSeconds":300}
```

State snapshot:

```json
{"type":"state_snapshot","nodeId":"node_01","state":"WATERING","remainingSeconds":120,"latestCommandId":"cmd-1"}
```

## WebTransport: Edge Gateway -> Backend

- Endpoint: `/iot?nodeId=node_01`.
- Telemetry: HTTP/3 Datagram.
- Command/ACK/heartbeat/StateSync: reliable bidirectional stream.
- Payload: Protobuf `IoTMessage`.

## Supported command actions

- `start_pump`.
- `stop_pump`.
- `recover`.
