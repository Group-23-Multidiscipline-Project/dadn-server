import { Injectable, Logger } from '@nestjs/common';
import {
  DeviceControlAction,
  DeviceControlCommand,
} from './device-transport.types';
import { WebTransportSessionRegistry } from './webtransport-session.registry';

@Injectable()
export class DeviceCommandService {
  private readonly logger = new Logger(DeviceCommandService.name);
  private readonly encoder = new TextEncoder();

  constructor(private readonly registry: WebTransportSessionRegistry) {}

  async sendControlCommand(input: {
    traceId: string;
    deviceId: string;
    action: DeviceControlAction;
    durationSeconds: number;
    now: Date;
  }): Promise<boolean> {
    const session = this.registry.get(input.deviceId);
    if (!session) {
      this.logger.warn(
        `Device command skipped; device is offline deviceId=${input.deviceId} action=${input.action}`,
      );
      return false;
    }

    const command = this.buildCommand(input);
    const stream = await session.createBidirectionalStream();
    const writer = stream.writable.getWriter();

    await writer.write(this.encoder.encode(JSON.stringify(command)));
    await writer.close();

    this.logger.log(
      `Sent WebTransport command deviceId=${input.deviceId} action=${input.action}`,
    );
    return true;
  }

  private buildCommand(input: {
    traceId: string;
    deviceId: string;
    action: DeviceControlAction;
    durationSeconds: number;
    now: Date;
  }): DeviceControlCommand {
    const command: DeviceControlCommand = {
      traceId: input.traceId,
      commandId: input.traceId,
      deviceId: input.deviceId,
      action: input.action,
      durationSeconds: input.durationSeconds,
      timestamp: input.now.toISOString(),
    };

    if (input.action === 'start_pump' || input.action === 'stop_pump') {
      command.status =
        input.action === 'start_pump' ? 'pending_on' : 'pending_off';
      command.shouldIrrigate = input.action === 'start_pump';
    }

    return command;
  }
}
