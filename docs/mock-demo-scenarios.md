# Mock Gateway Demo Scenarios

This file is the recommended checklist for testing the HTTP/3 patent flow without ESP32 hardware.

## Current Demo Timings

The backend is configured for live demo timing:

- `WATERING_DURATION_MS = 30s`
- `RECOVER_DURATION_MS = 12s`
- Trigger condition: `soilMoisture < 20` and `light > 500`

The original patent timing is `300s` watering and `120s` recovery. Use the shortened timing only for classroom demonstration.

## Required Terminal Setup

Backend terminal:

```powershell
cd C:\Users\ADMIN\dadn-server\backend
npm.cmd run webtransport:cert
npm.cmd run start:dev
```

Mock terminal:

```powershell
cd C:\Users\ADMIN\dadn-server\backend
$env:MOCK_SCENARIO="demo-cycle"
npm.cmd run start:mock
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

Telemetry:

- `moisture=60`
- `light=100`

Expected result:

- Backend remains in `MONITORING`.
- No `start_pump` command is issued.
- MongoDB `event_logs` contains only `MONITORING` rows.

Use this to prove the backend does not irrigate when thresholds are not met.

## Scenario 2: demo-cycle

Command:

```powershell
$env:MOCK_SCENARIO="demo-cycle"
npm.cmd run start:mock
```

Telemetry phases:

- `0-10s`: safe, `moisture=60`, `light=100`
- `10-22s`: trigger window, `moisture=15`, `light=600`
- `22s+`: safe again, `moisture=60`, `light=100`

Expected state sequence:

```text
MONITORING
-> WATERING for about 30s
-> RECOVERY for about 12s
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

## Scenario 3: persistent-trigger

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
