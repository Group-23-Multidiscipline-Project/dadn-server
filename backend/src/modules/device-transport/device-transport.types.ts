export type DeviceControlAction = 'start_pump' | 'stop_pump' | 'recover';

export interface DeviceControlCommand {
  commandId: string;
  nodeId: string;
  action: DeviceControlAction;
  durationSec: number;
  timestampUnixMs: number;
  status?: 'pending_on' | 'pending_off';
  shouldIrrigate?: boolean;
}

export interface DeviceTransportSession {
  closed: Promise<unknown>;
  createBidirectionalStream(): Promise<{
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  }>;
  close(closeInfo?: { closeCode: number; reason: string }): void;
}

export interface DeviceCommandAck {
  nodeId: string;
  commandId: string;
  success: boolean;
  state: string;
}
