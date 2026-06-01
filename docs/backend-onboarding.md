# Backend Onboarding

## Install

```bash
cd backend
pnpm install
```

## Environment

```bash
PORT=3000
MONGO_URI=<mongodb-uri>
WEBTRANSPORT_ENABLED=true
WEBTRANSPORT_HOST=0.0.0.0
WEBTRANSPORT_PORT=4433
WEBTRANSPORT_CERT_PATH=./certs/localhost.crt
WEBTRANSPORT_KEY_PATH=./certs/localhost.key
NODE_ID=node_01
SERIAL_PORT=COM3
SERIAL_BAUD_RATE=115200
WEBTRANSPORT_URL=https://127.0.0.1:4433/iot?nodeId=node_01
```

## Local Certificate

```bash
pnpm run webtransport:cert
```

## Run Backend

```bash
pnpm run start:dev
```

The Nest REST API listens on `3000`. The WebTransport HTTP/3 listener runs in the same Nest process on UDP/TCP port `4433`.

## Run Edge Gateway

```bash
pnpm run start:edge
```

The Edge Gateway:

- opens a Serial connection to ESP32;
- opens a WebTransport HTTP/3 session to Backend;
- sends ESP32 telemetry as Protobuf `IoTMessage` over Datagram;
- receives Protobuf control commands over reliable bidirectional streams;
- forwards commands to ESP32 as JSON lines over Serial;
- forwards ESP32 ACKs back to Backend over reliable bidirectional streams;
- sends `StateSyncRequest` immediately after reconnect before unlocking telemetry.
