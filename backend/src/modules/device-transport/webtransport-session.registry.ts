import { Injectable, Logger } from '@nestjs/common';
import { DeviceTransportSession } from './device-transport.types';

@Injectable()
export class WebTransportSessionRegistry {
  private readonly logger = new Logger(WebTransportSessionRegistry.name);
  private readonly sessions = new Map<string, DeviceTransportSession>();

  register(deviceId: string, session: DeviceTransportSession): void {
    const previousSession = this.sessions.get(deviceId);
    if (previousSession && previousSession !== session) {
      previousSession.close({
        closeCode: 4001,
        reason: 'replaced by a newer session',
      });
    }

    this.sessions.set(deviceId, session);
    this.logger.log(`WebTransport device connected: ${deviceId}`);

    session.closed.finally(() => {
      if (this.sessions.get(deviceId) === session) {
        this.sessions.delete(deviceId);
        this.logger.log(`WebTransport device disconnected: ${deviceId}`);
      }
    });
  }

  get(deviceId: string): DeviceTransportSession | undefined {
    return this.sessions.get(deviceId);
  }

  has(deviceId: string): boolean {
    return this.sessions.has(deviceId);
  }
}
