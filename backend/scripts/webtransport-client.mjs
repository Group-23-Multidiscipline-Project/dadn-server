import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import '@fails-components/webtransport-transport-http3-quiche';
import { WebTransport, quicheLoaded } from '@fails-components/webtransport';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const deviceId = process.env.DEVICE_ID ?? 'node_01';
const url =
  process.env.WEBTRANSPORT_URL ??
  `https://127.0.0.1:4433/iot?deviceId=${deviceId}`;
const certPath = process.env.WEBTRANSPORT_CERT_PATH ?? './certs/localhost.crt';
let telemetrySeq = 0;
let lastCommandId = null;

function certificateHash() {
  const cert = readFileSync(certPath);
  return {
    algorithm: 'sha-256',
    value: createHash('sha256').update(cert).digest(),
  };
}

async function sendTelemetry(transport) {
  const writer = transport.datagrams.writable.getWriter();

  setInterval(() => {
    const payload = {
      type: 'telemetry',
      deviceId,
      seq: ++telemetrySeq,
      moisture: Math.round(Math.random() * 100),
      light: Math.round(Math.random() * 100),
      timestamp: new Date().toISOString(),
    };

    void writer.write(encoder.encode(JSON.stringify(payload)));
    console.log('telemetry sent', payload);
  }, 2000);
}

async function stateSync(transport) {
  const stream = await transport.createBidirectionalStream();
  const writer = stream.writable.getWriter();

  await writer.write(
    encoder.encode(
      JSON.stringify({
        type: 'state_sync',
        deviceId,
        lastSeenSeq: telemetrySeq,
        lastCommandId,
      }),
    ),
  );
  await writer.close();

  const reader = stream.readable.getReader();
  const chunks = [];

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
  }

  const snapshot = JSON.parse(decoder.decode(Buffer.concat(chunks)));
  console.log('state snapshot received', snapshot);
}

async function readControlCommands(transport) {
  const reader = transport.incomingBidirectionalStreams.getReader();

  while (true) {
    const { value: stream, done } = await reader.read();
    if (done) {
      break;
    }

    const streamReader = stream.readable.getReader();
    const chunks = [];

    while (true) {
      const { value, done: streamDone } = await streamReader.read();
      if (streamDone) {
        break;
      }
      chunks.push(value);
    }

    const command = JSON.parse(decoder.decode(Buffer.concat(chunks)));
    console.log('control command received', command);
    lastCommandId = command.commandId ?? command.traceId ?? lastCommandId;

    const ackStream = await transport.createBidirectionalStream();
    const writer = ackStream.writable.getWriter();
    await writer.write(
      encoder.encode(
        JSON.stringify({
          type: 'ack',
          deviceId,
          state:
            command.action === 'recover' ? 'RECOVERING done' : 'WATERING done',
          timestamp: new Date().toISOString(),
        }),
      ),
    );
    await writer.close();
  }
}

await quicheLoaded;

const transport = new WebTransport(url, {
  serverCertificateHashes: [certificateHash()],
});

await transport.ready;
console.log(`connected: ${url}`);

await stateSync(transport);
void sendTelemetry(transport);
await readControlCommands(transport);
