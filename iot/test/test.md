# Serial Gateway Test Scenarios

The `iot` firmware no longer owns Internet transport. It emits JSON lines over
Serial to an Edge Gateway process. The Edge Gateway is responsible for sending
telemetry to the backend over WebTransport datagrams and forwarding commands
back to the device over Serial.

## Telemetry line emitted by firmware

```json
{"type":"telemetry","deviceId":"node_01","moisture":42.5,"light":70.2,"temperature":29.1,"humidity":81.0,"timestampMs":123456}
```

## Command line accepted by firmware

```json
{"type":"command","commandId":"cmd-1","action":"start_pump","durationSeconds":300}
```

Supported actions:

- `start_pump`
- `stop_pump`
- `recover`

## ACK line emitted by firmware

```json
{"type":"ack","deviceId":"node_01","state":"WATERING done","timestampMs":125000}
```

## State sync snapshot accepted by firmware

```json
{"type":"state_snapshot","state":"WATERING","remainingSeconds":120,"lastCommandId":"cmd-1"}
```
