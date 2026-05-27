#ifndef SERIAL_GATEWAY_TASK_H
#define SERIAL_GATEWAY_TASK_H

#include <Arduino.h>

void TaskSerialGateway(void *pvParameters);
void publish_confirm(const String &message);

#endif
