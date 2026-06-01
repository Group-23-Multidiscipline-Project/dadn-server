# WebTransport Edge Gateway Test Flow

## 1. Install and build

```bash
pnpm install
pnpm build
```

## 2. Generate local TLS certificate

```bash
pnpm run webtransport:cert
```

## 3. Start NestJS + WebTransport server

```bash
WEBTRANSPORT_ENABLED=true pnpm run start:dev
```

Expected logs:

```txt
WebTransport server listening on 0.0.0.0:4433
```

## 4. Start real Edge Gateway

```bash
NODE_ID=node_01 SERIAL_PORT=COM3 SERIAL_BAUD_RATE=115200 pnpm run start:edge
```

Expected gateway behavior:

- connects to `https://127.0.0.1:4433/iot?nodeId=node_01`;
- sends `StateSyncRequest` first;
- forwards ESP32 telemetry JSON lines to WebTransport Datagram as Protobuf;
- forwards Backend command streams to ESP32 JSON lines;
- forwards ESP32 ACK JSON lines to Backend reliable streams.

## 5. Verify REST state/history

```bash
curl "http://localhost:3000/device/sensors/history?nodeId=node_01&limit=10"
curl "http://localhost:3000/state/node_01"
curl "http://localhost:3000/event-logs?deviceId=node_01&limit=20"
```

## 6. Trigger watering path

Use the physical sensors:

- make soil moisture lower than `20`;
- make light higher than `500`.

Backend should transition through:

```txt
MONITORING -> WATERING -> RECOVERY -> MONITORING
```

The server sends `start_pump`, `stop_pump`, and `recover` commands over bidirectional streams. The Edge Gateway forwards them to ESP32 over Serial and ESP32 replies with ACKs containing the same `commandId`.
