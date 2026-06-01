import { Module } from '@nestjs/common';
import { DeviceTransportModule } from '../device-transport/device-transport.module';
import { DeviceIngestModule } from '../device-ingest/device-ingest.module';
import { EventChainingModule } from '../event-chaining/event-chaining.module';
import { ConfigModule } from '../config/config.module';
import { WebTransportServerService } from './webtransport.server';

@Module({
  imports: [
    ConfigModule,
    DeviceTransportModule,
    DeviceIngestModule,
    EventChainingModule,
  ],
  providers: [WebTransportServerService],
})
export class WebTransportModule {}
