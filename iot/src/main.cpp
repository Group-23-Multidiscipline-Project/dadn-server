#include <Arduino.h>
#include "sensor_task.h"
#include "serial_gateway_task.h"


void setup() {
  Serial.begin(115200);
  Serial.println("\n--- HỆ THỐNG YOLOFARM KHỞI ĐỘNG ---");
  
  // Stack: 4096 bytes, Priority: 1 (Normal)
  xTaskCreate(TaskReadSensors, "SensorTask", 4096, NULL, 1, NULL);
  
  xTaskCreate(TaskSerialGateway, "SerialGatewayTask", 4096, NULL, 2, NULL);
}

void loop() {
  vTaskDelete(NULL); 
}
