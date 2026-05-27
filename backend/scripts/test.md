# WebTransport Test Flow

## 1. Install and build

```bash
pnpm install
pnpm build
```

## 2. Generate local TLS certificate

```bash
pnpm webtransport:cert
```

## 3. Start NestJS + WebTransport server

```bash
WEBTRANSPORT_ENABLED=true pnpm start:dev
```

Expected logs:

```txt
WebTransport server listening on 0.0.0.0:4433
```

## 4. Start mock Edge Gateway client

```bash
pnpm start:wt:client
```

Expected client behavior:

- Connects to `https://127.0.0.1:4433/iot?deviceId=node_01`.
- Sends simulated telemetry datagrams every 2 seconds.
- Listens for reliable bidirectional stream commands.
- Replies with ACK over a reliable bidirectional stream.

## 5. Verify REST state/history

```bash
curl "http://localhost:3000/device/sensors/history?nodeId=node_01&limit=10"
curl "http://localhost:3000/state/node_01"
curl "http://localhost:3000/event-logs?deviceId=node_01&limit=20"
```

## 6. Trigger watering path with simulated data

The mock client sends random telemetry. To force the automatic watering rule,
temporarily change `scripts/webtransport-client.mjs` telemetry values to:

```js
moisture: 10,
light: 80,
```

Then restart the client. Backend should transition through:

```txt
MONITOR -> WATERING -> RECOVER -> MONITOR
```

The server sends `start_pump`, `stop_pump`, and `recover` commands over
bidirectional streams. The mock client prints received commands and sends ACKs.
