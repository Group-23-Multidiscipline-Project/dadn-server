export interface WebTransportTelemetryMessage {
  nodeId: string;
  seq: number;
  soilMoisture: number;
  light: number;
  temperature?: number;
  humidity?: number;
  timestampUnixMs: number;
}

export interface WebTransportAckMessage {
  nodeId: string;
  commandId: string;
  success: boolean;
  state: string;
  timestampUnixMs: number;
}

export interface WebTransportStateSyncRequest {
  nodeId: string;
  lastSeenSeq: number;
  lastCommandId: string;
  timestampUnixMs: number;
}
