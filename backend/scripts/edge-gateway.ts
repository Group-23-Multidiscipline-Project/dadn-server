process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ReadlineParser } from '@serialport/parser-readline';
import { SerialPort } from 'serialport';

type PayloadType =
  | 'telemetry'
  | 'command'
  | 'ack'
  | 'heartbeat'
  | 'state_sync_request'
  | 'state_snapshot';

type TelemetryPayload = {
  seq: number;
  soilMoisture: number;
  light: number;
  temperature?: number;
  humidity?: number;
};

type CommandPayload = {
  commandId: string;
  action: string;
  durationSec: number;
};

type AckPayload = {
  commandId: string;
  success: boolean;
  state: string;
};

type StateSyncRequestPayload = {
  lastSeenSeq: number;
  lastCommandId: string;
};

type StateSnapshotPayload = {
  state: string;
  remainingSeconds: number;
  latestCommandId: string;
};

type IoTMessage =
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'telemetry';
      telemetry: TelemetryPayload;
    }
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'command';
      command: CommandPayload;
    }
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'ack';
      ack: AckPayload;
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
      stateSyncRequest: StateSyncRequestPayload;
    }
  | {
      nodeId: string;
      timestampUnixMs: number;
      payloadType: 'state_snapshot';
      stateSnapshot: StateSnapshotPayload;
    };

type WireField = {
  fieldNumber: number;
  wireType: number;
  valueStart: number;
  valueEnd: number;
  varint?: bigint;
};

type SerialMessage = {
  type?: string;
  deviceId?: string;
  nodeId?: string;
  moisture?: number;
  soilMoisture?: number;
  light?: number;
  temperature?: number;
  humidity?: number;
  timestampMs?: number;
  commandId?: string;
  state?: string;
  status?: string;
  success?: boolean;
};

type ActiveTransport = {
  transport: any;
  datagramWriter: WritableStreamDefaultWriter<Uint8Array>;
};

const nodeId = process.env.NODE_ID ?? 'node_01';
const serialPath = process.env.SERIAL_PORT ?? 'COM3';
const serialBaudRate = Number(process.env.SERIAL_BAUD_RATE ?? 115200);
const webTransportUrl =
  process.env.WEBTRANSPORT_URL ?? `https://127.0.0.1:4433/iot?nodeId=${nodeId}`;
const certPath = process.env.WEBTRANSPORT_CERT_PATH ?? './certs/localhost.crt';
const reconnectDelayMs = Number(process.env.GATEWAY_RECONNECT_DELAY_MS ?? 2000);

let activeTransport: ActiveTransport | null = null;
let telemetryUnlocked = false;
let reconnecting = false;
let lastSeenSeq = 0;
let localTelemetrySeq = 0;
let lastCommandId = '';
const pendingCommandWriters = new Map<
  string,
  WritableStreamDefaultWriter<Uint8Array>
>();
type WebTransportRuntime = {
  WebTransport: new (url: string, options: unknown) => any;
  quicheLoaded: Promise<unknown>;
};

type WebTransportClientOptions = {
  serverCertificateHashes: Array<{
    algorithm: 'sha-256';
    value: Buffer;
  }>;
  requireUnreliable: boolean;
  forceReliable: boolean;
};

let webTransportModule: WebTransportRuntime | null = null;
const nativeImport = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<any>;

async function loadWebTransport(): Promise<WebTransportRuntime> {
  if (!webTransportModule) {
    await nativeImport('@fails-components/webtransport-transport-http3-quiche');
    const loaded = await nativeImport('@fails-components/webtransport');
    webTransportModule = {
      WebTransport: loaded.WebTransport,
      quicheLoaded: loaded.quicheLoaded,
    };
  }

  return webTransportModule;
}

const serial = new SerialPort({
  path: serialPath,
  baudRate: serialBaudRate,
  autoOpen: false,
});
const parser = serial.pipe(new ReadlineParser({ delimiter: '\n' }));

function certificateHash() {
  const cert = new X509Certificate(readFileSync(certPath, 'utf8'));
  return {
    algorithm: 'sha-256',
    value: createHash('sha256').update(cert.raw).digest(),
  } as const;
}

function webTransportClientOptions(): WebTransportClientOptions {
  return {
    serverCertificateHashes: [certificateHash()],
    requireUnreliable: true,
    forceReliable: false,
  };
}

function datagramWritableWriter(
  transport: any,
): WritableStreamDefaultWriter<Uint8Array> {
  const datagrams = transport.datagrams as any;

  if (datagrams?.writable?.getWriter) {
    return datagrams.writable.getWriter();
  }

  if (datagrams?.createWritable) {
    return datagrams.createWritable().getWriter();
  }

  throw new Error('WebTransport datagram writable stream is unavailable');
}

function openSerial(): Promise<void> {
  return new Promise((resolve, reject) => {
    serial.open((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

function writeSerialJson(payload: Record<string, unknown>): void {
  serial.write(`${JSON.stringify(payload)}\n`, (error) => {
    if (error) {
      console.error('[serial] write failed', error.message);
    }
  });
}

parser.on('data', (line: string) => {
  void handleSerialLine(line);
});

serial.on('error', (error) => {
  console.error('[serial] error', error.message);
});

async function handleSerialLine(rawLine: string): Promise<void> {
  const line = rawLine.trim();
  if (!line) {
    return;
  }

  let message: SerialMessage;
  try {
    message = JSON.parse(line) as SerialMessage;
  } catch {
    console.log('[esp32]', line);
    return;
  }

  if (message.type === 'telemetry') {
    await forwardTelemetry(message);
    return;
  }

  if (message.type === 'ack' || message.type === 'status') {
    await forwardAck(message);
  }
}

async function forwardTelemetry(message: SerialMessage): Promise<void> {
  if (!telemetryUnlocked || !activeTransport) {
    console.log('[gateway] telemetry paused until StateSync completes');
    return;
  }

  const moisture = numberValue(message.moisture ?? message.soilMoisture);
  const light = numberValue(message.light);
  if (moisture === null || light === null) {
    console.warn('[gateway] telemetry ignored: missing moisture/light');
    return;
  }

  localTelemetrySeq += 1;
  lastSeenSeq = localTelemetrySeq;

  const encoded = encodeMessage({
    nodeId: message.nodeId ?? message.deviceId ?? nodeId,
    timestampUnixMs: Date.now(),
    payloadType: 'telemetry',
    telemetry: {
      seq: localTelemetrySeq,
      soilMoisture: moisture,
      light,
      temperature: optionalNumber(message.temperature),
      humidity: optionalNumber(message.humidity),
    },
  });

  try {
    await activeTransport.datagramWriter.write(encoded);
    console.log(
      `[datagram] telemetry seq=${localTelemetrySeq} moisture=${moisture} light=${light}`,
    );
  } catch (error) {
    console.error('[datagram] write failed', errorMessage(error));
    telemetryUnlocked = false;
  }
}

async function forwardAck(message: SerialMessage): Promise<void> {
  if (!activeTransport) {
    console.warn('[gateway] ACK ignored: WebTransport offline');
    return;
  }

  const commandId = message.commandId ?? lastCommandId;
  if (!commandId) {
    console.warn('[gateway] ACK ignored: missing commandId');
    return;
  }

  const writer =
    pendingCommandWriters.get(commandId) ??
    (await activeTransport.transport.createBidirectionalStream()).writable.getWriter();
  await writer.write(
    encodeMessage({
      nodeId: message.nodeId ?? message.deviceId ?? nodeId,
      timestampUnixMs: Date.now(),
      payloadType: 'ack',
      ack: {
        commandId,
        success: message.success ?? true,
        state: message.state ?? message.status ?? 'ACK',
      },
    }),
  );
  await writer.close();
  pendingCommandWriters.delete(commandId);
  console.log(`[stream] ACK sent commandId=${commandId}`);
}

async function connectLoop(): Promise<void> {
  if (reconnecting) {
    return;
  }

  reconnecting = true;

  while (true) {
    try {
      activeTransport = await connectWebTransport();
      telemetryUnlocked = false;
      await performStateSync(activeTransport.transport);
      telemetryUnlocked = true;
      console.log('[gateway] telemetry unlocked after StateSync');

      await Promise.race([
        readControlCommands(activeTransport.transport),
        activeTransport.transport.closed,
      ]);
    } catch (error) {
      console.error('[gateway] connection failed', errorMessage(error));
    } finally {
      telemetryUnlocked = false;
      activeTransport = null;
    }

    console.log(`[gateway] reconnecting in ${reconnectDelayMs}ms`);
    await delay(reconnectDelayMs);
  }
}

async function connectWebTransport(): Promise<ActiveTransport> {
  const { WebTransport, quicheLoaded } = await loadWebTransport();
  await quicheLoaded;
  const transport = new WebTransport(webTransportUrl, webTransportClientOptions());

  await transport.ready;
  console.log(`[gateway] connected ${webTransportUrl}`);

  return {
    transport,
    datagramWriter: datagramWritableWriter(transport),
  };
}

async function performStateSync(transport: any): Promise<void> {
  const stream = await transport.createBidirectionalStream();
  const writer = stream.writable.getWriter();

  await writer.write(
    encodeMessage({
      nodeId,
      timestampUnixMs: Date.now(),
      payloadType: 'state_sync_request',
      stateSyncRequest: {
        lastSeenSeq,
        lastCommandId,
      },
    }),
  );
  await writer.close();
  console.log(
    `[statesync] request sent nodeId=${nodeId} lastSeenSeq=${lastSeenSeq} lastCommandId=${lastCommandId || 'none'}`,
  );

  const response = decodeMessage(await readStream(stream.readable));
  if (response.payloadType !== 'state_snapshot') {
    throw new Error(`Expected StateSnapshot, got ${response.payloadType}`);
  }

  const snapshot = response.stateSnapshot;
  if (snapshot.latestCommandId) {
    lastCommandId = snapshot.latestCommandId;
  }

  writeSerialJson({
    type: 'state_snapshot',
    nodeId,
    state: snapshot.state,
    remainingSeconds: snapshot.remainingSeconds,
    latestCommandId: snapshot.latestCommandId,
  });
  console.log(
    `[statesync] snapshot applied state=${snapshot.state} remainingSeconds=${snapshot.remainingSeconds} latestCommandId=${snapshot.latestCommandId || 'none'}`,
  );
}

async function readControlCommands(transport: any): Promise<void> {
  const reader = transport.incomingBidirectionalStreams.getReader();

  while (true) {
    const { value: stream, done } = await reader.read();
    if (done) {
      return;
    }

    const message = decodeMessage(await readStream(stream.readable));
    if (message.payloadType !== 'command') {
      console.warn(`[stream] unsupported payload=${message.payloadType}`);
      continue;
    }

    lastCommandId = message.command.commandId;
    const writer = stream.writable.getWriter();
    pendingCommandWriters.set(message.command.commandId, writer);
    setTimeout(() => {
      if (pendingCommandWriters.get(message.command.commandId) === writer) {
        pendingCommandWriters.delete(message.command.commandId);
        void writer.close().catch(() => undefined);
      }
    }, 10_000);
    writeSerialJson({
      type: 'command',
      nodeId,
      commandId: message.command.commandId,
      action: message.command.action,
      duration_sec: message.command.durationSec,
      durationSeconds: message.command.durationSec,
    });
    console.log(
      `[stream] command forwarded commandId=${message.command.commandId} action=${message.command.action} durationSec=${message.command.durationSec}`,
    );
  }
}

async function readStream(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
  }

  return concat(chunks);
}

function encodeMessage(message: IoTMessage): Uint8Array {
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
      encodeBytesField(14, encodeStateSyncRequest(message.stateSyncRequest)),
    );
  } else {
    fields.push(encodeBytesField(15, encodeStateSnapshot(message.stateSnapshot)));
  }

  return concat(fields);
}

function decodeMessage(bytes: Uint8Array): IoTMessage {
  let decodedNodeId = '';
  let timestampUnixMs = 0;
  let decodedPayload: Record<string, unknown> | null = null;

  for (const field of readFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 2) {
      decodedNodeId = decodeUtf8(bytes.subarray(field.valueStart, field.valueEnd));
    } else if (field.fieldNumber === 2 && field.wireType === 0) {
      timestampUnixMs = Number(field.varint ?? 0n);
    } else if (field.fieldNumber === 10 && field.wireType === 2) {
      decodedPayload = {
        payloadType: 'telemetry',
        telemetry: decodeTelemetry(bytes.subarray(field.valueStart, field.valueEnd)),
      };
    } else if (field.fieldNumber === 11 && field.wireType === 2) {
      decodedPayload = {
        payloadType: 'command',
        command: decodeCommand(bytes.subarray(field.valueStart, field.valueEnd)),
      };
    } else if (field.fieldNumber === 12 && field.wireType === 2) {
      decodedPayload = {
        payloadType: 'ack',
        ack: decodeAck(bytes.subarray(field.valueStart, field.valueEnd)),
      };
    } else if (field.fieldNumber === 13 && field.wireType === 2) {
      decodedPayload = { payloadType: 'heartbeat' };
    } else if (field.fieldNumber === 14 && field.wireType === 2) {
      decodedPayload = {
        payloadType: 'state_sync_request',
        stateSyncRequest: decodeStateSyncRequest(
          bytes.subarray(field.valueStart, field.valueEnd),
        ),
      };
    } else if (field.fieldNumber === 15 && field.wireType === 2) {
      decodedPayload = {
        payloadType: 'state_snapshot',
        stateSnapshot: decodeStateSnapshot(
          bytes.subarray(field.valueStart, field.valueEnd),
        ),
      };
    }
  }

  if (!decodedNodeId || !decodedPayload) {
    throw new Error('Malformed IoTMessage');
  }

  return {
    nodeId: decodedNodeId,
    timestampUnixMs,
    ...decodedPayload,
  } as IoTMessage;
}

function encodeTelemetry(payload: TelemetryPayload): Uint8Array {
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

function decodeTelemetry(bytes: Uint8Array): TelemetryPayload {
  const payload: TelemetryPayload = {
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

function encodeCommand(payload: CommandPayload): Uint8Array {
  return concat([
    encodeStringField(1, payload.commandId),
    encodeStringField(2, payload.action),
    encodeVarintField(3, BigInt(Math.max(0, payload.durationSec))),
  ]);
}

function decodeCommand(bytes: Uint8Array): CommandPayload {
  const payload: CommandPayload = {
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

function encodeAck(payload: AckPayload): Uint8Array {
  return concat([
    encodeStringField(1, payload.commandId),
    encodeVarintField(2, payload.success ? 1n : 0n),
    encodeStringField(3, payload.state),
  ]);
}

function decodeAck(bytes: Uint8Array): AckPayload {
  const payload: AckPayload = {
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

function encodeStateSyncRequest(payload: StateSyncRequestPayload): Uint8Array {
  return concat([
    encodeVarintField(1, BigInt(Math.max(0, payload.lastSeenSeq))),
    encodeStringField(2, payload.lastCommandId),
  ]);
}

function decodeStateSyncRequest(bytes: Uint8Array): StateSyncRequestPayload {
  const payload: StateSyncRequestPayload = {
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

function encodeStateSnapshot(payload: StateSnapshotPayload): Uint8Array {
  return concat([
    encodeStringField(1, payload.state),
    encodeVarintField(2, BigInt(Math.max(0, payload.remainingSeconds))),
    encodeStringField(3, payload.latestCommandId),
  ]);
}

function decodeStateSnapshot(bytes: Uint8Array): StateSnapshotPayload {
  const payload: StateSnapshotPayload = {
    state: 'MONITORING',
    remainingSeconds: 0,
    latestCommandId: '',
  };

  for (const field of readFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 2) {
      payload.state = decodeUtf8(bytes.subarray(field.valueStart, field.valueEnd));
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

function numberValue(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function optionalNumber(value: unknown): number | undefined {
  const number = numberValue(value);
  return number === null ? undefined : number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<void> {
  await openSerial();
  console.log(`[serial] opened ${serialPath} at ${serialBaudRate}`);
  await connectLoop();
}

void main().catch((error) => {
  console.error('[gateway] fatal', errorMessage(error));
  process.exitCode = 1;
});
