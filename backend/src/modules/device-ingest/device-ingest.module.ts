import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DeviceIngestService } from './device-ingest.service';
import { DeviceIngestController } from './device-ingest.controller';
import {
  IrrigationEvent,
  IrrigationEventSchema,
} from './schemas/irrigation-event.schema';
import {
  SensorReading,
  SensorReadingSchema,
} from './schemas/sensor-reading.schema';
import {
  DeviceSystemLog,
  DeviceSystemLogSchema,
} from './schemas/system-log.schema';
import { ConfigModule } from '../config/config.module';
import { EventChainingModule } from '../event-chaining/event-chaining.module';
import { SensorPayloadAdapterService } from './sensor-payload-adapter.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SensorReading.name, schema: SensorReadingSchema },
      { name: IrrigationEvent.name, schema: IrrigationEventSchema },
      { name: DeviceSystemLog.name, schema: DeviceSystemLogSchema },
    ]),
    ConfigModule,
    EventChainingModule,
  ],
  exports: [DeviceIngestService],
  controllers: [DeviceIngestController],
  providers: [DeviceIngestService, SensorPayloadAdapterService],
})
export class DeviceIngestModule {}
