#include "serial_gateway_task.h"
#include <ArduinoJson.h>
#include "globals.h"
#include "pump_relay.h"

const String NODE_ID = "node_01";

static unsigned long lastTelemetryPublish = 0;
static const unsigned long TELEMETRY_INTERVAL_MS = 2000;
static String inputBuffer;
static String lastCommandId = "";

static void write_json_line(const JsonDocument &doc) {
  serializeJson(doc, Serial);
  Serial.println();
}

static int resolve_duration_seconds(const JsonDocument &doc) {
  if (doc.containsKey("durationSeconds")) {
    return doc["durationSeconds"] | 0;
  }

  if (doc.containsKey("duration_sec")) {
    return doc["duration_sec"] | 0;
  }

  return 0;
}

static void publish_ack(
  const String &commandId,
  const String &state,
  const bool success
) {
  StaticJsonDocument<256> doc;
  doc["type"] = "ack";
  doc["nodeId"] = NODE_ID;
  doc["deviceId"] = NODE_ID;
  doc["commandId"] = commandId;
  doc["success"] = success;
  doc["state"] = state;
  doc["timestampMs"] = millis();

  write_json_line(doc);
}

void publish_confirm(const String &message) {
  publish_ack(lastCommandId, message, true);
}

static void publish_telemetry() {
  if (isPumpOn || isRecovering) {
    return;
  }

  StaticJsonDocument<320> doc;
  doc["type"] = "telemetry";
  doc["nodeId"] = NODE_ID;
  doc["deviceId"] = NODE_ID;
  doc["moisture"] = currentSoilMoisture;
  doc["soilMoisture"] = currentSoilMoisture;
  doc["light"] = currentLightLevel;
  doc["temperature"] = currentAirTemp;
  doc["humidity"] = currentAirHumidity;
  doc["timestampMs"] = millis();

  write_json_line(doc);
}

static void apply_start_pump(const int durationSeconds) {
  isRecovering = false;
  remainingTime = durationSeconds;
  isTimerActive = durationSeconds > 0;
  pump_turn_on();
}

static void apply_stop_pump() {
  isTimerActive = false;
  isRecovering = false;
  remainingTime = 0;
  pump_turn_off();
}

static void apply_recovery(const int durationSeconds) {
  isRecovering = true;
  remainingTime = durationSeconds;
  isTimerActive = durationSeconds > 0;
  pump_turn_off();
}

static void handle_control_command(const JsonDocument &doc) {
  const String action = doc["action"] | "";
  const String commandId = doc["commandId"] | "";
  const int durationSeconds = resolve_duration_seconds(doc);

  if (commandId.length() == 0) {
    publish_ack("", "missing_command_id", false);
    return;
  }

  if (commandId == lastCommandId) {
    publish_ack(commandId, "duplicate_ignored", true);
    return;
  }

  lastCommandId = commandId;

  if (action == "start_pump") {
    apply_start_pump(durationSeconds);
    publish_ack(commandId, "pump_on", true);
    return;
  }

  if (action == "stop_pump") {
    apply_stop_pump();
    publish_ack(commandId, "WATERING done", true);
    return;
  }

  if (action == "recover") {
    apply_recovery(durationSeconds);
    publish_ack(commandId, "RECOVERY started", true);
    return;
  }

  publish_ack(commandId, "unknown_action", false);
}

static void handle_state_snapshot(const JsonDocument &doc) {
  const String state = doc["state"] | "MONITORING";
  const int remainingSeconds = doc["remainingSeconds"] | 0;
  const String latestCommandId = doc["latestCommandId"] | "";

  if (latestCommandId.length() > 0) {
    lastCommandId = latestCommandId;
  }

  if (state == "WATERING" && remainingSeconds > 0) {
    remainingTime = remainingSeconds;
    isTimerActive = true;
    isRecovering = false;
    pump_turn_on();
    publish_ack(lastCommandId, "STATE_SYNC WATERING applied", true);
    return;
  }

  if (state == "RECOVERY" && remainingSeconds > 0) {
    remainingTime = remainingSeconds;
    isTimerActive = true;
    isRecovering = true;
    pump_turn_off();
    publish_ack(lastCommandId, "STATE_SYNC RECOVERY applied", true);
    return;
  }

  remainingTime = 0;
  isTimerActive = false;
  isRecovering = false;
  pump_turn_off();
  publish_ack(lastCommandId, "STATE_SYNC MONITORING applied", true);
}

static void handle_serial_line(const String &line) {
  StaticJsonDocument<640> doc;
  DeserializationError error = deserializeJson(doc, line);

  if (error) {
    Serial.println("[SERIAL] Invalid JSON command from gateway");
    return;
  }

  const String type = doc["type"] | "";
  if (type == "command" || doc.containsKey("action")) {
    handle_control_command(doc);
    return;
  }

  if (type == "state_snapshot") {
    handle_state_snapshot(doc);
    return;
  }
}

void TaskSerialGateway(void *pvParameters) {
  while (1) {
    while (Serial.available() > 0) {
      const char c = static_cast<char>(Serial.read());
      if (c == '\n') {
        inputBuffer.trim();
        if (inputBuffer.length() > 0) {
          handle_serial_line(inputBuffer);
        }
        inputBuffer = "";
      } else {
        inputBuffer += c;
      }
    }

    const unsigned long now = millis();
    if (now - lastTelemetryPublish >= TELEMETRY_INTERVAL_MS) {
      lastTelemetryPublish = now;
      publish_telemetry();
    }

    vTaskDelay(10 / portTICK_PERIOD_MS);
  }
}
