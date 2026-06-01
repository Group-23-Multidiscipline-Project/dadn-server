# Serial Gateway Test Scenarios

The `iot` firmware does not own Internet transport. It emits JSON lines over Serial to an Edge Gateway process. The Edge Gateway sends telemetry to Backend over WebTransport Datagram and forwards Backend commands back to ESP32 over Serial.

## Telemetry line emitted by firmware

```json
{"type":"telemetry","nodeId":"node_01","deviceId":"node_01","moisture":42.5,"soilMoisture":42.5,"light":700.2,"temperature":29.1,"humidity":81.0,"timestampMs":123456}
```

## Command line accepted by firmware

```json
{"type":"command","nodeId":"node_01","commandId":"cmd-1","action":"start_pump","duration_sec":300,"durationSeconds":300}
```

Supported actions:

- `start_pump`
- `stop_pump`
- `recover`

## ACK line emitted by firmware

```json
{"type":"ack","nodeId":"node_01","deviceId":"node_01","commandId":"cmd-1","success":true,"state":"WATERING done","timestampMs":125000}
```

## Duplicate command behavior

If firmware receives the same `commandId` twice, the second command does not touch the relay and still returns an ACK:

```json
{"type":"ack","nodeId":"node_01","deviceId":"node_01","commandId":"cmd-1","success":true,"state":"duplicate_ignored","timestampMs":126000}
```

## State sync snapshot accepted by firmware

```json
{"type":"state_snapshot","nodeId":"node_01","state":"WATERING","remainingSeconds":120,"latestCommandId":"cmd-1"}
```
