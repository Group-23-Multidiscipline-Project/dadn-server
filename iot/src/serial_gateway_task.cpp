#include "serial_gateway_task.h"
#include <ArduinoJson.h>
#include "globals.h"
#include "pump_relay.h"

const String NODE_ID = "node_01";

static unsigned long lastTelemetryPublish = 0;
static const unsigned long TELEMETRY_INTERVAL_MS = 2000;
static String inputBuffer;

static void write_json_line(const JsonDocument &doc) {
  serializeJson(doc, Serial);
  Serial.println();
}

void publish_confirm(const String &message) {
  StaticJsonDocument<192> doc;
  doc["type"] = "ack";
  doc["deviceId"] = NODE_ID;
  doc["state"] = message;
  doc["timestampMs"] = millis();

  write_json_line(doc);
}

static void publish_telemetry() {
  if (isPumpOn || isRecovering) {
    return;
  }

  StaticJsonDocument<256> doc;
  doc["type"] = "telemetry";
  doc["deviceId"] = NODE_ID;
  doc["moisture"] = currentSoilMoisture;
  doc["light"] = currentLightLevel;
  doc["temperature"] = currentAirTemp;
  doc["humidity"] = currentAirHumidity;
  doc["timestampMs"] = millis();

  write_json_line(doc);
}

static void handle_control_command(const JsonDocument &doc) {
  const String action = doc["action"] | "";
  const int durationSeconds = doc["durationSeconds"] | 0;

  if (action == "start_pump") {
    isRecovering = false;
    remainingTime = durationSeconds;
    isTimerActive = durationSeconds > 0;
    pump_turn_on();
    publish_confirm("pump_on");
    return;
  }

  if (action == "recover") {
    isRecovering = true;
    remainingTime = durationSeconds;
    isTimerActive = durationSeconds > 0;
    pump_turn_off();
    publish_confirm("RECOVERING started");
    return;
  }

  if (action == "stop_pump") {
    isTimerActive = false;
    isRecovering = false;
    remainingTime = 0;
    pump_turn_off();
    publish_confirm("WATERING done");
  }
}

static void handle_serial_line(const String &line) {
  StaticJsonDocument<512> doc;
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
    const String state = doc["state"] | "";
    const int remainingSeconds = doc["remainingSeconds"] | 0;

    if (state == "WATERING") {
      remainingTime = remainingSeconds;
      isTimerActive = remainingSeconds > 0;
      isRecovering = false;
      pump_turn_on();
    } else {
      remainingTime = remainingSeconds;
      isTimerActive = remainingSeconds > 0;
      isRecovering = state == "RECOVER";
      pump_turn_off();
    }

    publish_confirm("STATE_SYNC applied");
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
