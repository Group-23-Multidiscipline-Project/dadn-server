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
```

## Local certificate

```bash
pnpm webtransport:cert
```

## Run

```bash
pnpm start:dev
```

The Nest REST API listens on `3000`. The WebTransport HTTP/3 listener runs in
the same Nest process on UDP/TCP port `4433`.

## Mock Edge Gateway

```bash
pnpm start:wt:client
```

The mock client simulates an Edge Gateway:

- opens a WebTransport session;
- sends telemetry datagrams;
- receives control commands over bidirectional streams;
- replies with ACK streams.
