export type DeviceControlAction = 'start_pump' | 'stop_pump' | 'recover';

export interface DeviceControlCommand {
  traceId: string;
  commandId: string;
  deviceId: string;
  action: DeviceControlAction;
  durationSeconds: number;
  timestamp: string;
  status?: 'pending_on' | 'pending_off';
  shouldIrrigate?: boolean;
}

export interface DeviceTransportSession {
  closed: Promise<unknown>;
  createBidirectionalStream(): Promise<{
    writable: WritableStream<Uint8Array>;
  }>;
  close(closeInfo?: { closeCode: number; reason: string }): void;
}
