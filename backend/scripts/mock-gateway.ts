process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import readline from 'node:readline';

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

type ActiveConnection = {
  id: number;
  transport: any;
  datagramWriter: WritableStreamDefaultWriter<Uint8Array>;
  telemetryTimer: NodeJS.Timeout | null;
  statePollTimer: NodeJS.Timeout | null;
  hardwareTimer: NodeJS.Timeout | null;
};

type MockScenarioId =
  | 'baseline'
  | 'demo-cycle'
  | 'timed-cycle'
  | 'single-cycle'
  | 'persistent-trigger';

type ScenarioTelemetry = {
  soilMoisture: number;
  light: number;
  label: string;
};

type TimedCycleStep = ScenarioTelemetry & {
  atMs: number;
};

const timedCycleSteps: TimedCycleStep[] = [
  {
    atMs: 0,
    soilMoisture: 56,
    light: 420,
    label: '01_SAFE_RANGE_FIRST_0S',
  },
  {
    atMs: 5_000,
    soilMoisture: 49,
    light: 455,
    label: '02_SAFE_RANGE_SECOND_5S',
  },
  {
    atMs: 10_000,
    soilMoisture: 16,
    light: 720,
    label: '03_TRIGGER_WATERING_10S',
  },
  {
    atMs: 15_000,
    soilMoisture: 47,
    light: 480,
    label: '04_SAFE_DURING_WATERING_15S',
  },
  {
    atMs: 25_000,
    soilMoisture: 51,
    light: 440,
    label: '05_SAFE_AFTER_WATERING_START_RECOVERY_25S',
  },
  {
    atMs: 30_000,
    soilMoisture: 54,
    light: 465,
    label: '06_SAFE_DURING_RECOVERY_30S',
  },
  {
    atMs: 36_000,
    soilMoisture: 58,
    light: 430,
    label: '07_SAFE_END_RECOVERY_36S',
  },
];

const nodeId = process.env.NODE_ID ?? 'node_01';
const webTransportUrl =
  process.env.WEBTRANSPORT_URL ?? `https://127.0.0.1:4433/iot?nodeId=${nodeId}`;
const certPath = process.env.WEBTRANSPORT_CERT_PATH ?? './certs/localhost.crt';
const triggerAfterMs = Number(process.env.MOCK_TRIGGER_AFTER_MS ?? 10000);
const reconnectDelayMs = Number(process.env.MOCK_RECONNECT_DELAY_MS ?? 2000);
const connectTimeoutMs = Number(process.env.MOCK_CONNECT_TIMEOUT_MS ?? 5000);
const statePollIntervalMs = Number(
  process.env.MOCK_STATE_POLL_INTERVAL_MS ?? 2000,
);
const restStateUrl =
  process.env.MOCK_REST_STATE_URL ?? `http://localhost:3000/state/${nodeId}`;
const scenarioId = resolveScenarioId(process.env.MOCK_SCENARIO);
const telemetryIntervalMs = Number(
  process.env.MOCK_TELEMETRY_INTERVAL_MS ??
    (scenarioId === 'timed-cycle' ? 1000 : 2000),
);

let active: ActiveConnection | null = null;
let nextConnectionId = 1;
let lastSeenSeq = 0;
let lastCommandId = '';
let telemetryUnlocked = false;
let scenarioStartedAt = Date.now();
let reconnectInProgress = false;
let retryLoopActive = false;
let lastPrintedBackendState = '';
let timedCycleStepIndex = 0;
let timedCycleCompleteLogged = false;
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
const nativeImport = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<any>;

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

function certificateHash() {
  const pem = readFileSync(certPath, 'utf8');
  const cert = new X509Certificate(pem);
  const fingerprint = createHash('sha256').update(cert.raw).digest();

  console.log(
    `[mock] trusting certificate ${certPath} fingerprint256=${fingerprint.toString('hex')}`,
  );

  return {
    algorithm: 'sha-256',
    value: fingerprint,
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

async function connect(): Promise<void> {
  const { WebTransport, quicheLoaded } = await loadWebTransport();
  await withTimeout(
    quicheLoaded,
    connectTimeoutMs,
    'QUIC runtime load timeout',
  );

  const connectionId = nextConnectionId;
  nextConnectionId += 1;

  const transport = new WebTransport(
    webTransportUrl,
    webTransportClientOptions(),
  );
  transport.ready.catch(() => undefined);
  transport.closed.catch(() => undefined);

  try {
    await withTimeout(
      transport.ready,
      connectTimeoutMs,
      'WebTransport ready timeout',
    );
  } catch (error) {
    try {
      transport.close?.({
        closeCode: 1001,
        reason: 'connect timeout',
      });
    } catch {
      // ignore close failures while the transport is half-open
    }
    throw error;
  }
  const datagramWriter = datagramWritableWriter(transport);

  active = {
    id: connectionId,
    transport,
    datagramWriter,
    telemetryTimer: null,
    statePollTimer: null,
    hardwareTimer: null,
  };

  telemetryUnlocked = false;
  console.log(`[mock] Connected HTTP/3/WebTransport id=${connectionId}`);
  await stateSync(connectionId, transport);

  if (!active || active.id !== connectionId) {
    return;
  }

  telemetryUnlocked = true;
  console.log('[mock] StateSync complete -> unlock telemetry datagrams');

  if (scenarioId === 'timed-cycle') {
    scenarioStartedAt = Date.now();
    timedCycleStepIndex = 0;
    timedCycleCompleteLogged = false;
  }

  void sendTelemetry(connectionId);
  active.telemetryTimer = setInterval(() => {
    void sendTelemetry(connectionId);
  }, telemetryIntervalMs);
  active.statePollTimer = setInterval(() => {
    void pollBackendState(connectionId);
  }, statePollIntervalMs);
  void pollBackendState(connectionId);

  void readControlCommands(connectionId, transport);

  transport.closed
    .catch((error: unknown) => {
      console.error('[mock] Transport closed with error:', errorMessage(error));
    })
    .finally(() => {
      if (active?.id === connectionId && !reconnectInProgress) {
        console.warn('[mock] Transport closed unexpectedly');
        cleanupActive();
        void connectWithRetry();
      }
    });
}

async function connectWithRetry(): Promise<void> {
  if (retryLoopActive) {
    return;
  }

  retryLoopActive = true;
  try {
    while (!active) {
      try {
        await connect();
      } catch (error) {
        console.error(
          `[mock] connect failed: ${errorMessage(error)}. Retrying in ${reconnectDelayMs}ms`,
        );
        await delay(reconnectDelayMs);
      }
    }
  } finally {
    retryLoopActive = false;
  }
}

async function reconnect(): Promise<void> {
  if (reconnectInProgress) {
    console.log('[mock] Reconnect already in progress');
    return;
  }

  reconnectInProgress = true;
  console.log('[mock] Manual reconnect requested by key r');
  cleanupActive();

  try {
    await connectWithRetry();
  } finally {
    reconnectInProgress = false;
  }
}

function cleanupActive(): void {
  if (!active) {
    telemetryUnlocked = false;
    return;
  }

  const connection = active;
  active = null;
  telemetryUnlocked = false;

  if (connection.telemetryTimer) {
    clearInterval(connection.telemetryTimer);
  }

  if (connection.statePollTimer) {
    clearInterval(connection.statePollTimer);
  }

  if (connection.hardwareTimer) {
    clearTimeout(connection.hardwareTimer);
  }

  try {
    connection.transport.close?.({
      closeCode: 1000,
      reason: 'mock reconnect',
    });
  } catch (error) {
    console.warn('[mock] close ignored:', errorMessage(error));
  }
}

async function stateSync(connectionId: number, transport: any): Promise<void> {
  const stream = await transport.createBidirectionalStream();
  const writer = stream.writable.getWriter();

  const request: IoTMessage = {
    nodeId,
    timestampUnixMs: Date.now(),
    payloadType: 'state_sync_request',
    stateSyncRequest: {
      lastSeenSeq,
      lastCommandId,
    },
  };

  await writer.write(encodeMessage(request));
  await writer.close();
  console.log(
    `[statesync] -> StateSyncRequest nodeId=${nodeId} lastSeenSeq=${lastSeenSeq} lastCommandId=${lastCommandId || 'none'}`,
  );

  const response = decodeMessage(await readStream(stream.readable));
  if (connectionId !== active?.id) {
    return;
  }

  if (response.payloadType !== 'state_snapshot') {
    throw new Error(`Expected state_snapshot, got ${response.payloadType}`);
  }

  const snapshot = response.stateSnapshot;
  if (snapshot.latestCommandId) {
    lastCommandId = snapshot.latestCommandId;
  }

  console.log(
    `[statesync] <- StateSnapshot state=${snapshot.state} remainingSeconds=${snapshot.remainingSeconds} latestCommandId=${snapshot.latestCommandId || 'none'}`,
  );
}

async function sendTelemetry(connectionId: number): Promise<void> {
  if (!active || active.id !== connectionId || !telemetryUnlocked) {
    return;
  }

  const elapsedMs = Date.now() - scenarioStartedAt;
  const telemetry = resolveScenarioTelemetry(elapsedMs);
  if (!telemetry) {
    return;
  }

  lastSeenSeq += 1;

  const message: IoTMessage = {
    nodeId,
    timestampUnixMs: Date.now(),
    payloadType: 'telemetry',
    telemetry: {
      seq: lastSeenSeq,
      soilMoisture: telemetry.soilMoisture,
      light: telemetry.light,
      temperature: 29 + Math.random() * 2,
      humidity: 70 + Math.random() * 10,
    },
  };

  await active.datagramWriter.write(encodeMessage(message));
  console.log(
    `[datagram] telemetry seq=${lastSeenSeq} scenario=${scenarioId} phase=${telemetry.label} moisture=${telemetry.soilMoisture} light=${telemetry.light}`,
  );
}

function resolveScenarioId(value: string | undefined): MockScenarioId {
  if (
    value === 'baseline' ||
    value === 'demo-cycle' ||
    value === 'timed-cycle' ||
    value === 'single-cycle' ||
    value === 'persistent-trigger'
  ) {
    return value;
  }

  return 'demo-cycle';
}

function resolveScenarioTelemetry(elapsedMs: number): ScenarioTelemetry | null {
  if (scenarioId === 'baseline') {
    return {
      soilMoisture: 60,
      light: 100,
      label: 'safe',
    };
  }

  if (scenarioId === 'timed-cycle') {
    const nextStep = timedCycleSteps[timedCycleStepIndex];
    if (nextStep && elapsedMs >= nextStep.atMs) {
      timedCycleStepIndex += 1;
      return nextStep;
    }

    if (
      !nextStep &&
      !timedCycleCompleteLogged &&
      elapsedMs >= timedCycleSteps[timedCycleSteps.length - 1].atMs + 2_000
    ) {
      timedCycleCompleteLogged = true;
      if (active?.telemetryTimer) {
        clearInterval(active.telemetryTimer);
        active.telemetryTimer = null;
      }
      console.log('[mock] timed-cycle complete -> telemetry stopped');
    }

    return null;
  }

  if (scenarioId === 'demo-cycle') {
    if (elapsedMs < triggerAfterMs) {
      return {
        soilMoisture: 60,
        light: 100,
        label: '01_MONITORING_SAFE',
      };
    }

    if (elapsedMs < triggerAfterMs + 12_000) {
      return {
        soilMoisture: 15,
        light: 600,
        label: '02_TRIGGER_WATERING_ONCE',
      };
    }

    return {
      soilMoisture: 60,
      light: 100,
      label: '03_SAFE_OBSERVE_RECOVERY',
    };
  }

  if (scenarioId === 'single-cycle') {
    if (elapsedMs < triggerAfterMs) {
      return {
        soilMoisture: 60,
        light: 100,
        label: 'safe-before-trigger',
      };
    }

    if (elapsedMs < triggerAfterMs + 40_000) {
      return {
        soilMoisture: 15,
        light: 600,
        label: 'trigger-window',
      };
    }

    return {
      soilMoisture: 60,
      light: 100,
      label: 'safe-after-cycle',
    };
  }

  if (elapsedMs < triggerAfterMs) {
    return {
      soilMoisture: 60,
      light: 100,
      label: 'safe-before-trigger',
    };
  }

  return {
    soilMoisture: 15,
    light: 600,
    label: 'persistent-trigger',
  };
}

async function pollBackendState(connectionId: number): Promise<void> {
  if (!active || active.id !== connectionId) {
    return;
  }

  try {
    const response = await fetch(restStateUrl);
    if (!response.ok) {
      console.warn(`[backend-state] poll failed status=${response.status}`);
      return;
    }

    const state = (await response.json()) as Record<string, unknown>;
    const printable = [
      `state=${state.state ?? 'unknown'}`,
      `remaining=${state.remainingSeconds ?? 'unknown'}s`,
      `action=${state.action ?? 'unknown'}`,
      `lastSeq=${state.lastTelemetrySeq ?? 'unknown'}`,
      `latestCommandId=${state.latestCommandId || 'none'}`,
    ].join(' ');

    if (printable !== lastPrintedBackendState) {
      lastPrintedBackendState = printable;
      console.log(`[backend-state] ${printable}`);
    }
  } catch (error) {
    console.warn(`[backend-state] poll error: ${errorMessage(error)}`);
  }
}

async function readControlCommands(
  connectionId: number,
  transport: any,
): Promise<void> {
  const reader = transport.incomingBidirectionalStreams.getReader();

  while (active?.id === connectionId) {
    const { value: stream, done } = await reader.read();
    if (done) {
      return;
    }

    const message = decodeMessage(await readStream(stream.readable));
    if (message.payloadType !== 'command') {
      console.log(`[stream] ignored payload=${message.payloadType}`);
      continue;
    }

    const command = message.command;
    const duplicate = command.commandId === lastCommandId;

    console.log(
      `[stream] Command received commandId=${command.commandId} action=${command.action} durationSec=${command.durationSec}`,
    );

    if (duplicate) {
      console.log(
        'Giả lập phần cứng: Nhận lệnh trùng lặp -> Bỏ qua kích hoạt, chỉ gửi lại ACK',
      );
    } else {
      lastCommandId = command.commandId;
      console.log(
        `[hardware] execute once commandId=${command.commandId} action=${command.action}`,
      );
      scheduleHardwareCompletion(connectionId, command);
    }

    await sendAck(command, stream);
  }
}

function scheduleHardwareCompletion(
  connectionId: number,
  command: CommandPayload,
): void {
  if (!active || active.id !== connectionId) {
    return;
  }

  if (active.hardwareTimer) {
    clearTimeout(active.hardwareTimer);
    active.hardwareTimer = null;
  }

  const completionState = resolveCompletionAckState(command.action);
  if (!completionState || command.durationSec <= 0) {
    return;
  }

  active.hardwareTimer = setTimeout(() => {
    void sendDelayedCompletionAck(connectionId, command, completionState);
  }, command.durationSec * 1000);

  console.log(
    `[hardware] scheduled completion ACK state="${completionState}" after ${command.durationSec}s`,
  );
}

async function sendDelayedCompletionAck(
  connectionId: number,
  command: CommandPayload,
  state: string,
): Promise<void> {
  if (!active || active.id !== connectionId) {
    return;
  }

  active.hardwareTimer = null;

  try {
    const stream = await active.transport.createBidirectionalStream();
    await sendAckWithState(command.commandId, state, stream);
    console.log(
      `[hardware] completion ACK sent commandId=${command.commandId} state="${state}"`,
    );
  } catch (error) {
    console.error(
      `[hardware] completion ACK failed commandId=${command.commandId}: ${errorMessage(error)}`,
    );
  }
}

async function sendAck(
  command: CommandPayload,
  stream: {
    writable: WritableStream<Uint8Array>;
  },
): Promise<void> {
  await sendAckWithState(
    command.commandId,
    resolveAckState(command.action),
    stream,
  );
}

async function sendAckWithState(
  commandId: string,
  state: string,
  stream: {
    writable: WritableStream<Uint8Array>;
  },
): Promise<void> {
  const writer = stream.writable.getWriter();

  await writer.write(
    encodeMessage({
      nodeId,
      timestampUnixMs: Date.now(),
      payloadType: 'ack',
      ack: {
        commandId,
        success: true,
        state,
      },
    }),
  );
  await writer.close();
  console.log(
    `[stream] ACK sent commandId=${commandId} state="${state}" success=true`,
  );
}

function resolveAckState(action: string): string {
  if (action === 'start_pump') {
    return 'pump_on';
  }

  if (action === 'stop_pump') {
    return 'WATERING done';
  }

  if (action === 'recover') {
    return 'ACK';
  }

  return 'ACK';
}

function resolveCompletionAckState(action: string): string | null {
  if (action === 'start_pump') {
    return 'WATERING done';
  }

  if (action === 'recover') {
    return 'RECOVERY done';
  }

  return null;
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
    fields.push(
      encodeBytesField(15, encodeStateSnapshot(message.stateSnapshot)),
    );
  }

  return concat(fields);
}

function decodeMessage(bytes: Uint8Array): IoTMessage {
  let decodedNodeId = '';
  let timestampUnixMs = 0;
  let decodedPayload: Record<string, unknown> | null = null;

  for (const field of readFields(bytes)) {
    if (field.fieldNumber === 1 && field.wireType === 2) {
      decodedNodeId = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      );
    } else if (field.fieldNumber === 2 && field.wireType === 0) {
      timestampUnixMs = Number(field.varint ?? 0n);
    } else if (field.fieldNumber === 10 && field.wireType === 2) {
      decodedPayload = {
        payloadType: 'telemetry',
        telemetry: decodeTelemetry(
          bytes.subarray(field.valueStart, field.valueEnd),
        ),
      };
    } else if (field.fieldNumber === 11 && field.wireType === 2) {
      decodedPayload = {
        payloadType: 'command',
        command: decodeCommand(
          bytes.subarray(field.valueStart, field.valueEnd),
        ),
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
      payload.commandId = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      );
    } else if (field.fieldNumber === 2 && field.wireType === 2) {
      payload.action = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      );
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
      payload.commandId = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      );
    } else if (field.fieldNumber === 2 && field.wireType === 0) {
      payload.success = (field.varint ?? 0n) !== 0n;
    } else if (field.fieldNumber === 3 && field.wireType === 2) {
      payload.state = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      );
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
      payload.lastCommandId = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      );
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
      payload.state = decodeUtf8(
        bytes.subarray(field.valueStart, field.valueEnd),
      );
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timeout: NodeJS.Timeout;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timeout);
  });
}

function setupKeyboard(): void {
  const terminal = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  terminal.on('line', (line) => {
    const command = line.trim().toLowerCase();
    if (command === 'r') {
      void reconnect();
      return;
    }

    if (command === 'q') {
      cleanupActive();
      terminal.close();
      process.exit(0);
    }

    console.log('[mock] Commands: r = reconnect + StateSync, q = quit');
  });

  console.log(
    '[mock] Commands: r + Enter = reconnect + StateSync, q + Enter = quit',
  );
}

async function main(): Promise<void> {
  console.log(`[mock] nodeId=${nodeId}`);
  console.log(`[mock] url=${webTransportUrl}`);
  console.log(`[mock] scenario=${scenarioId}`);
  console.log(
    `[mock] scenarios: baseline=safe only; timed-cycle=0s safe -> 5s safe changed -> 10s trigger -> 15s watering safe -> 25s recovery -> 30s recovery safe -> 36s end; demo-cycle=safe -> trigger -> safe; single-cycle=safe -> 40s trigger -> safe; persistent-trigger=safe -> trigger forever`,
  );
  console.log(`[mock] backend state poll=${restStateUrl}`);
  setupKeyboard();
  await connectWithRetry();
}

void main().catch((error) => {
  console.error('[mock] fatal:', errorMessage(error));
  process.exitCode = 1;
});
