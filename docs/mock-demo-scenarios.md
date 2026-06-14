# Mock Gateway Demo Scenarios

This file is the recommended checklist for testing the HTTP/3 patent flow without ESP32 hardware.

## Current Demo Timings

The backend is configured for live demo timing:

- `WATERING_DURATION_MS = 15s`
- `RECOVER_DURATION_MS = 10s`
- Trigger condition: `soilMoisture < 20` and `light > 500`

The original patent timing is `300s` watering and `120s` recovery. Use the shortened timing only for classroom demonstration.

## Required Terminal Setup

### Option A: Backend in Docker

Use this option when another machine does not want to install Node/pnpm directly for the backend runtime.

Backend container terminal:

```bash
cd dadn-server/backend
docker compose up --build
```

The compose command runs:

```bash
pnpm run webtransport:cert && pnpm start:dev
```

Meaning:

- `pnpm run webtransport:cert` generates `certs/localhost.crt` and `certs/localhost.key`.
- The Nest backend reads those files through `WEBTRANSPORT_CERT_PATH` and `WEBTRANSPORT_KEY_PATH`.
- REST API is exposed on `http://localhost:3000`.
- WebTransport/HTTP/3 is exposed on `https://127.0.0.1:4433` through Docker port `4433/udp`.

Mock terminal on the host machine:

```bash
cd dadn-server/backend
pnpm install
MOCK_SCENARIO=timed-cycle pnpm start:mock
```

The mock reads the same generated certificate from `./certs/localhost.crt`, prints its SHA-256 fingerprint, then connects to:

```text
https://127.0.0.1:4433/iot?nodeId=node_01
```

If the mock cannot connect, check these first:

- Docker compose maps `4433:4433/udp`.
- `.env` has `WEBTRANSPORT_HOST=0.0.0.0`.
- `.env` uses `WEBTRANSPORT_CERT_PATH=./certs/localhost.crt` and `WEBTRANSPORT_KEY_PATH=./certs/localhost.key`.
- MongoDB is reachable from the backend container.

### Option B: Backend directly on host

Backend terminal:

```powershell
cd backend
npm.cmd run webtransport:cert
npm.cmd run start:dev
```

```bash
pnpm run webtransport:cert
pnpm run start:dev
```

Mock terminal:

```powershell
cd backend
$env:MOCK_SCENARIO="timed-cycle"
npm.cmd run start:mock
```

```bash
cd backend
export MOCK_SCENARIO="timed-cycle"
pnpm start:mock
```

## Test Each Scenario

Recommended order for a clean presentation:

1. Start backend first.
2. Wait until Nest prints that the HTTP server and WebTransport server are listening.
3. Run one mock scenario in a second terminal.
4. Observe mock logs, backend logs, frontend dashboard, and MongoDB documents.
5. Stop the mock after the scenario completes.
6. Reset MongoDB before the next scenario if you want `seq`, `latestCommandId`, and event logs to look clean.

Run `baseline`:

```bash
cd dadn-server/backend
MOCK_SCENARIO=baseline pnpm start:mock
```

Run `timed-cycle`:

```bash
cd dadn-server/backend
MOCK_SCENARIO=timed-cycle pnpm start:mock
```

Run `demo-cycle`:

```bash
cd dadn-server/backend
MOCK_SCENARIO=demo-cycle pnpm start:mock
```

Run `single-cycle`:

```bash
cd dadn-server/backend
MOCK_SCENARIO=single-cycle pnpm start:mock
```

Run `persistent-trigger`:

```bash
cd dadn-server/backend
MOCK_SCENARIO=persistent-trigger pnpm start:mock
```

On Windows PowerShell, set the scenario in two commands:

```powershell
$env:MOCK_SCENARIO="timed-cycle"
npm.cmd run start:mock
```

```
0s   safe telemetry -> MONITORING
5s   safe telemetry khác -> vẫn MONITORING
10s  trigger telemetry -> MONITORING -> WATERING, BE gửi start_pump 15s
      mock ACK ngay: pump_on
15s  safe telemetry trong lúc WATERING -> vẫn WATERING, còn khoảng 10s
25s  hết watering:
      mock gửi completion ACK: WATERING done
      BE chuyển WATERING -> RECOVERY, gửi recover 10s
      mock ACK ngay: ACK
35s  mock gửi completion ACK: RECOVERY done
      BE chuyển RECOVERY -> MONITORING
36s  safe telemetry cuối -> vẫn MONITORING, kết thúc
```

Reset MongoDB before each scenario:

```powershell
mongosh dadn --eval "db.device_states.deleteMany({deviceId:'node_01'}); db.sensor_readings.deleteMany({'meta.nodeId':'node_01'}); db.event_logs.deleteMany({deviceId:'node_01'}); db.irrigation_events.deleteMany({nodeId:'node_01'}); db.device_system_logs.deleteMany({});"
```

## Scenario 1: baseline

Command:

```powershell
$env:MOCK_SCENARIO="baseline"
npm.cmd run start:mock
```

```bash
export MOCK_SCENARIO="baseline"
pnpm start:mock
```

Telemetry:

- `moisture=60`
- `light=100`

Expected result:

- Backend remains in `MONITORING`.
- No `start_pump` command is issued.
- MongoDB `event_logs` contains only `MONITORING` rows.

Use this to prove the backend does not irrigate when thresholds are not met.

## Scenario 2: timed-cycle

Command:

```powershell
$env:MOCK_SCENARIO="timed-cycle"
npm.cmd run start:mock
```

```bash
export MOCK_SCENARIO="timed-cycle"
pnpm start:mock
```

Telemetry timeline:

| Time | Payload | Expected meaning |
|---:|---|---|
| `0s` | `moisture=56`, `light=420` | In safe range, does not water. |
| `5s` | `moisture=49`, `light=455` | Still safe range, different values, does not water. |
| `10s` | `moisture=16`, `light=720` | Trigger condition, backend starts watering. |
| `15s` | `moisture=47`, `light=480` | Safe range during the 15s watering window. Backend stays `WATERING`. |
| `25s` | `moisture=51`, `light=440` | Sent after watering duration ends; this advances backend to `RECOVERY`. |
| `36s` | `moisture=58`, `light=430` | Sent after recovery duration ends; this advances backend back to `MONITORING` and ends telemetry. |

ACK/confirm behavior:

- When mock receives `start_pump`, it ACKs immediately with `pump_on`.
- After the 15s watering command duration, mock sends delayed completion ACK `WATERING done`.
- Backend bridges `WATERING done` into `confirmWatering`, then moves `WATERING -> RECOVERY` and issues `recover`.
- When mock receives `recover`, it ACKs immediately with generic `ACK` for command receipt compatibility.
- After the 10s recovery command duration, mock sends delayed completion ACK `RECOVERY done`.
- Backend bridges `RECOVERY done` into `confirmWatering`, then moves `RECOVERY -> MONITORING`.
- If a delayed `WATERING done` arrives after the backend is already in `RECOVERY`, backend ignores it and keeps waiting for `RECOVERY done`; this prevents RECOVERY from being closed early.

The safe telemetry during watering is kept to prove sensor data does not retrigger while the pump is active. No telemetry is sent during recovery, matching the real IoT behavior.

Expected state sequence:

```text
MONITORING
-> WATERING for about 15s
-> RECOVERY for about 10s
-> MONITORING
```

Expected backend terminal logs:

```text
[STATE] ... transition=MONITORING->WATERING ... action=start_pump ...
[STATE] ... transition=WATERING ... nextRemaining=...
[STATE] ... transition=WATERING->RECOVERY ... action=stop_pump ...
[STATE] ... transition=RECOVERY ... nextRemaining=...
[STATE] ... transition=RECOVERY->MONITORING ... action=none ...
```

Expected mock terminal logs:

```text
[backend-state] state=WATERING remaining=...
[backend-state] state=RECOVERY remaining=...
[backend-state] state=MONITORING remaining=0s
```

Use this as the main demo because it shows the state order clearly and prevents immediate re-trigger after recovery.

## Scenario 3: demo-cycle

Command:

```powershell
$env:MOCK_SCENARIO="demo-cycle"
npm.cmd run start:mock
```

```bash
export MOCK_SCENARIO="demo-cycle"
pnpm start:mock
```

Telemetry phases:

- `0-10s`: safe, `moisture=60`, `light=100`
- `10-22s`: trigger window, `moisture=15`, `light=600`
- `22s+`: safe again, `moisture=60`, `light=100`

This is the older loop-style demo. It is still useful for quick smoke testing, but `timed-cycle` is preferred because every send has different data.

## Scenario 4: persistent-trigger

Command:

```powershell
$env:MOCK_SCENARIO="persistent-trigger"
npm.cmd run start:mock
```

Telemetry phases:

- `0-10s`: safe
- `10s+`: trigger forever, `moisture=15`, `light=600`

Expected behavior:

```text
MONITORING -> WATERING -> RECOVERY -> MONITORING -> WATERING -> ...
```

This is not the clean classroom demo. It is a stress test that proves the system starts a new cycle if the farm is still dry and bright after recovery.

## Quick MongoDB Verification

Event timeline:

```powershell
mongosh dadn --eval "db.event_logs.find({deviceId:'node_01'}, {state:1, action:1, moisture:1, light:1, timestamp:1}).sort({timestamp:1}).pretty()"
```

Current device state:

```powershell
mongosh dadn --eval "db.device_states.find({deviceId:'node_01'}).pretty()"
```

## Pass Criteria Before Git Push

- `npm.cmd run build` passes.
- `demo-cycle` shows `MONITORING -> WATERING -> RECOVERY -> MONITORING`.
- No `QuotaExceededError`.
- No `ACK timeout or failure` during normal mock run.
- Backend and mock print the same WebTransport certificate fingerprint.
- Do not commit local generated files: `backend/certs`, `backend/dist`, `backend/node_modules`.
