import { Module } from '@nestjs/common';
import { DeviceCommandService } from './device-command.service';
import { WebTransportSessionRegistry } from './webtransport-session.registry';

@Module({
  providers: [DeviceCommandService, WebTransportSessionRegistry],
  exports: [DeviceCommandService, WebTransportSessionRegistry],
})
export class DeviceTransportModule {}
