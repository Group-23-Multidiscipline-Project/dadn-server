import { ChainState } from '../../schemas/device-state.schema';

export type IoTPayloadType =
  | 'telemetry'
  | 'command'
  | 'ack'
  | 'heartbeat'
  | 'state_sync_request'
  | 'state_snapshot';

export interface IoTTelemetryPayload {
  seq: number;
  soilMoisture: number;
  light: number;
  temperature?: number;
  humidity?: number;
}

export interface IoTCommandPayload {
  commandId: string;
  action: string;
  durationSec: number;
}

export interface IoTAckPayload {
  commandId: string;
  success: boolean;
  state: string;
}

export interface IoTStateSyncRequestPayload {
  lastSeenSeq: number;
  lastCommandId: string;
}

export interface IoTStateSnapshotPayload {
  state: ChainState;
  remainingSeconds: number;
  latestCommandId: string;
}

export type IoTMessage =
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'telemetry';
      telemetry: IoTTelemetryPayload;
    }
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'command';
      command: IoTCommandPayload;
    }
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'ack';
      ack: IoTAckPayload;
    }
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'heartbeat';
    }
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'state_sync_request';
      stateSyncRequest: IoTStateSyncRequestPayload;
    }
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'state_snapshot';
      stateSnapshot: IoTStateSnapshotPayload;
    };

type WireField = {
  fieldNumber: number;
  wireType: number;
  valueStart: number;
  valueEnd: number;
  varint?: bigint;
};

export class IoTMessageCodec {
  static encode(message: IoTMessage): Uint8Array {
    const fields: Uint8Array[] = [
      encodeStringField(1, message.nodeId),
      encodeVarintField(2, BigInt(Math.max(0, message.timestampUnixMs))),
    ];

    if (message.payloadType === 'telemetry') {
      fields.push(encodeBytesField(10, encodeTelemetry(message.telemetry)));
    } else if (message.payloadType === 'command') {
      fields.push(encodeBytesField(11, encodeCommand(message.command)));
    } else if (message.payloadType === 'ack') {
      fields.push(encodeBytesField(12, encodeAck(message.ack)));
    } else if (message.payloadType === 'heartbeat') {
      fields.push(encodeBytesField(13, new Uint8Array()));
    } else if (message.payloadType === 'state_sync_request') {
      fields.push(
        encodeBytesField(
          14,
          encodeStateSyncRequest(message.stateSyncRequest),
        ),
      );
    } else {
      fields.push(
        encodeBytesField(15, encodeStateSnapshot(message.stateSnapshot)),
      );
    }

    return concat(fields);
  }

  static decode(bytes: Uint8Array): IoTMessage {
    let nodeId = '';
    let timestampUnixMs = 0;
    let decodedPayload: Record<string, unknown> | null = null;

    for (const field of readFields(bytes)) {
      if (field.fieldNumber === 1 && field.wireType === 2) {
        nodeId = decodeUtf8(bytes.subarray(field.valueStart, field.valueEnd));
        continue;
      }

      if (field.fieldNumber === 2 && field.wireType === 0) {
        timestampUnixMs = Number(field.varint ?? 0n);
        continue;
      }

      if (field.fieldNumber === 10 && field.wireType === 2) {
        decodedPayload = {
          payloadType: 'telemetry',
          telemetry: decodeTelemetry(bytes.subarray(field.valueStart, field.valueEnd)),
        };
        continue;
      }

      if (field.fieldNumber === 11 && field.wireType === 2) {
        decodedPayload = {
          payloadType: 'command',
          command: decodeCommand(bytes.subarray(field.valueStart, field.valueEnd)),
        };
        continue;
      }

      if (field.fieldNumber === 12 && field.wireType === 2) {
        decodedPayload = {
          payloadType: 'ack',
          ack: decodeAck(bytes.subarray(field.valueStart, field.valueEnd)),
        };
        continue;
      }

      if (field.fieldNumber === 13 && field.wireType === 2) {
        decodedPayload = { payloadType: 'heartbeat' };
        continue;
      }

      if (field.fieldNumber === 14 && field.wireType === 2) {
        decodedPayload = {
          payloadType: 'state_sync_request',
          stateSyncRequest: decodeStateSyncRequest(
            bytes.subarray(field.valueStart, field.valueEnd),
          ),
        };
        continue;
      }

      if (field.fieldNumber === 15 && field.wireType === 2) {
        decodedPayload = {
          payloadType: 'state_snapshot',
          stateSnapshot: decodeStateSnapshot(
            bytes.subarray(field.valueStart, field.valueEnd),
          ),
        };
      }
    }

    if (!nodeId) {
      throw new Error('IoTMessage missing node_id');
    }

    if (!decodedPayload) {
      throw new Error('IoTMessage missing payload');
    }

    return {
      nodeId,
      timestampUnixMs,
      ...decodedPayload,
    } as IoTMessage;
  }
}

function encodeTelemetry(payload: IoTTelemetryPayload): Uint8Array {
  const fields = [
    encodeVarintField(1, BigInt(Math.max(0, payload.seq))),
    encodeFloatField(2, payload.soilMoisture),
    encodeFloatField(3, payload.light),
  ];

  if (payload.temperature !== undefined) {
    fields.push(encodeFloatField(4, payload.temperature));
  }

  if (payload.humidity !== undefined) {
    fields.push(encodeFloatField(5, payload.humidity));
  }

  return concat(fields);
}

function decodeTelemetry(bytes: Uint8Array): IoTTelemetryPayload {
  const payload: IoTTelemetryPayload = {
    seq: 0,
    soilMoisture: 0,
    light: 0,
  };

  for (const field of readFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 0) {
      payload.seq = Number(field.varint ?? 0n);
    } else if (field.fieldNumber === 2 && field.wireType === 5) {
      payload.soilMoisture = decodeFloat(bytes, field.valueStart);
    } else if (field.fieldNumber === 3 && field.wireType === 5) {
      payload.light = decodeFloat(bytes, field.valueStart);
    } else if (field.fieldNumber === 4 && field.wireType === 5) {
      payload.temperature = decodeFloat(bytes, field.valueStart);
    } else if (field.fieldNumber === 5 && field.wireType === 5) {
      payload.humidity = decodeFloat(bytes, field.valueStart);
    }
  }

  return payload;
}

function encodeCommand(payload: IoTCommandPayload): Uint8Array {
  return concat([
    encodeStringField(1, payload.commandId),
    encodeStringField(2, payload.action),
    encodeVarintField(3, BigInt(Math.max(0, payload.durationSec))),
  ]);
}

function decodeCommand(bytes: Uint8Array): IoTCommandPayload {
  const payload: IoTCommandPayload = {
    commandId: '',
    action: '',
    durationSec: 0,
  };

  for (const field of readFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 2) {
      payload.commandId = decodeUtf8(bytes.subarray(field.valueStart, field.valueEnd));
    } else if (field.fieldNumber === 2 && field.wireType === 2) {
      payload.action = decodeUtf8(bytes.subarray(field.valueStart, field.valueEnd));
    } else if (field.fieldNumber === 3 && field.wireType === 0) {
      payload.durationSec = Number(field.varint ?? 0n);
    }
  }

  return payload;
}

function encodeAck(payload: IoTAckPayload): Uint8Array {
  return concat([
    encodeStringField(1, payload.commandId),
    encodeVarintField(2, payload.success ? 1n : 0n),
    encodeStringField(3, payload.state),
  ]);
}

function decodeAck(bytes: Uint8Array): IoTAckPayload {
  const payload: IoTAckPayload = {
    commandId: '',
    success: false,
    state: '',
  };

  for (const field of readFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 2) {
      payload.commandId = decodeUtf8(bytes.subarray(field.valueStart, field.valueEnd));
    } else if (field.fieldNumber === 2 && field.wireType === 0) {
      payload.success = (field.varint ?? 0n) !== 0n;
    } else if (field.fieldNumber === 3 && field.wireType === 2) {
      payload.state = decodeUtf8(bytes.subarray(field.valueStart, field.valueEnd));
    }
  }

  return payload;
}

function encodeStateSyncRequest(
  payload: IoTStateSyncRequestPayload,
): Uint8Array {
  return concat([
    encodeVarintField(1, BigInt(Math.max(0, payload.lastSeenSeq))),
    encodeStringField(2, payload.lastCommandId),
  ]);
}

function decodeStateSyncRequest(bytes: Uint8Array): IoTStateSyncRequestPayload {
  const payload: IoTStateSyncRequestPayload = {
    lastSeenSeq: 0,
    lastCommandId: '',
  };

  for (const field of readFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 0) {
      payload.lastSeenSeq = Number(field.varint ?? 0n);
    } else if (field.fieldNumber === 2 && field.wireType === 2) {
      payload.lastCommandId = decodeUtf8(bytes.subarray(field.valueStart, field.valueEnd));
    }
  }

  return payload;
}

function encodeStateSnapshot(payload: IoTStateSnapshotPayload): Uint8Array {
  return concat([
    encodeStringField(1, payload.state),
    encodeVarintField(2, BigInt(Math.max(0, payload.remainingSeconds))),
    encodeStringField(3, payload.latestCommandId),
  ]);
}

function decodeStateSnapshot(bytes: Uint8Array): IoTStateSnapshotPayload {
  const payload: IoTStateSnapshotPayload = {
    state: ChainState.MONITORING,
    remainingSeconds: 0,
    latestCommandId: '',
  };

  for (const field of readFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 2) {
      payload.state = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      ) as ChainState;
    } else if (field.fieldNumber === 2 && field.wireType === 0) {
      payload.remainingSeconds = Number(field.varint ?? 0n);
    } else if (field.fieldNumber === 3 && field.wireType === 2) {
      payload.latestCommandId = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      );
    }
  }

  return payload;
}

function readFields(bytes: Uint8Array): WireField[] {
  const fields: WireField[] = [];
  let offset = 0;

  while (offset < bytes.length) {
    const key = readVarint(bytes, offset);
    offset = key.offset;

    const fieldNumber = Number(key.value >> 3n);
    const wireType = Number(key.value & 0x07n);
    let valueStart = offset;
    let valueEnd = offset;
    let varint: bigint | undefined;

    if (wireType === 0) {
      const decoded = readVarint(bytes, offset);
      varint = decoded.value;
      valueEnd = decoded.offset;
      offset = valueEnd;
    } else if (wireType === 2) {
      const length = readVarint(bytes, offset);
      offset = length.offset;
      valueStart = offset;
      valueEnd = offset + Number(length.value);
      offset = valueEnd;
    } else if (wireType === 5) {
      valueEnd = offset + 4;
      offset = valueEnd;
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wireType}`);
    }

    if (valueEnd > bytes.length) {
      throw new Error('Malformed protobuf field length');
    }

    fields.push({
      fieldNumber,
      wireType,
      valueStart,
      valueEnd,
      varint,
    });
  }

  return fields;
}

function encodeStringField(fieldNumber: number, value: string): Uint8Array {
  return encodeBytesField(fieldNumber, encodeUtf8(value));
}

function encodeBytesField(fieldNumber: number, value: Uint8Array): Uint8Array {
  return concat([
    encodeVarint(BigInt((fieldNumber << 3) | 2)),
    encodeVarint(BigInt(value.length)),
    value,
  ]);
}

function encodeVarintField(fieldNumber: number, value: bigint): Uint8Array {
  return concat([
    encodeVarint(BigInt((fieldNumber << 3) | 0)),
    encodeVarint(value),
  ]);
}

function encodeFloatField(fieldNumber: number, value: number): Uint8Array {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setFloat32(0, value, true);

  return concat([
    encodeVarint(BigInt((fieldNumber << 3) | 5)),
    new Uint8Array(buffer),
  ]);
}

function decodeFloat(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getFloat32(
    0,
    true,
  );
}

function readVarint(
  bytes: Uint8Array,
  startOffset: number,
): { value: bigint; offset: number } {
  let value = 0n;
  let shift = 0n;
  let offset = startOffset;

  while (offset < bytes.length) {
    const byte = BigInt(bytes[offset]);
    value |= (byte & 0x7fn) << shift;
    offset += 1;

    if ((byte & 0x80n) === 0n) {
      return { value, offset };
    }

    shift += 7n;
  }

  throw new Error('Unterminated protobuf varint');
}

function encodeVarint(value: bigint): Uint8Array {
  const bytes: number[] = [];
  let current = value;

  do {
    let byte = Number(current & 0x7fn);
    current >>= 7n;

    if (current !== 0n) {
      byte |= 0x80;
    }

    bytes.push(byte);
  } while (current !== 0n);

  return Uint8Array.from(bytes);
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }

  return output;
}

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function decodeUtf8(value: Uint8Array): string {
  return new TextDecoder().decode(value);
}
