# DADN API: WebTransport, Event Chaining, Dashboard

Backend dùng REST cho dashboard và WebTransport/HTTP/3 cho kênh thiết bị.

## Device Transport

- Edge Gateway kết nối tới `https://<host>:4433/iot?nodeId=node_01`.
- Telemetry đi qua HTTP/3 Datagram.
- Command, ACK, heartbeat và StateSync đi qua reliable bidirectional stream.
- Payload giữa Edge Gateway và Backend là Protobuf `IoTMessage`.
- Edge Gateway kết nối trực tiếp tới Backend, không qua message broker.

## REST APIs

### Sensor history

```http
GET /device/sensors/history?nodeId=node_01&sensor=soil_moisture&limit=50
GET /device/sensors/history?nodeId=node_01&sensor=light&limit=50
```

### Irrigation status

```http
GET /device/irrigation/status?nodeId=node_01
```

### System logs

```http
GET /device/system/logs?limit=50
```

### Event chaining state

```http
GET /state/node_01
GET /event-logs?deviceId=node_01&limit=50
```

## Test Flow

```bash
cd backend
pnpm install
pnpm run webtransport:cert
WEBTRANSPORT_ENABLED=true pnpm run start:dev
pnpm run start:edge
```

Verify:

```bash
curl "http://localhost:3000/device/sensors/history?nodeId=node_01&limit=10"
curl "http://localhost:3000/state/node_01"
curl "http://localhost:3000/event-logs?deviceId=node_01&limit=20"
```
