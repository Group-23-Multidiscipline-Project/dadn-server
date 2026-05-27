export interface WebTransportTelemetryMessage {
  type: 'telemetry';
  deviceId?: string;
  moisture?: number;
  soilMoisture?: number;
  light?: number;
  timestamp?: string;
}

export interface WebTransportAckMessage {
  type: 'ack' | 'status';
  deviceId?: string;
  state?: string;
  status?: string;
  timestamp?: string;
}

export interface WebTransportStateSyncRequest {
  type: 'state_sync';
  deviceId?: string;
  lastSeenSeq?: number;
  lastCommandId?: string;
}
