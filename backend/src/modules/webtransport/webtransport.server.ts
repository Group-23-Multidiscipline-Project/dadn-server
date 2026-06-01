import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { createHash, randomBytes, X509Certificate } from 'crypto';
import { readFileSync } from 'fs';
import { DeviceCommandService } from '../device-transport/device-command.service';
import { WebTransportSessionRegistry } from '../device-transport/webtransport-session.registry';
import { DeviceIngestService } from '../device-ingest/device-ingest.service';
import { EventChainingService } from '../event-chaining/event-chaining.service';
import { ConfigService } from '../config/config.service';
import { IoTMessage, IoTMessageCodec } from './iot-message.codec';

type WebTransportSession = {
  header?: Record<string, string>;
  closed: Promise<unknown>;
  datagrams: {
    readable: ReadableStream<Uint8Array>;
  };
  incomingBidirectionalStreams: ReadableStream<{
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  }>;
  createBidirectionalStream(): Promise<{
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<Uint8Array>;
  }>;
  close(closeInfo?: { closeCode: number; reason: string }): void;
};

type Http3ServerInstance = {
  ready: Promise<unknown>;
  startServer(): void | Promise<void>;
  stopServer(): void | Promise<void>;
  setRequestCallback(
    callback: (request: {
      header: Record<string, string>;
    }) => Promise<{
      status: number;
      path: string;
      header: Record<string, string>;
    }>,
  ): void;
  sessionStream(path: string): ReadableStream<WebTransportSession>;
};

@Injectable()
export class WebTransportServerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(WebTransportServerService.name);
  private server?: Http3ServerInstance;

  constructor(
    private readonly config: ConfigService,
    private readonly registry: WebTransportSessionRegistry,
    private readonly ingest: DeviceIngestService,
    private readonly eventChainingService: EventChainingService,
    private readonly deviceCommandService: DeviceCommandService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.config.webTransport.enabled) {
      this.logger.log('WebTransport server is disabled');
      return;
    }

    const { Http3Server } = await import('@fails-components/webtransport');
    await import('@fails-components/webtransport-transport-http3-quiche');

    const cert = readFileSync(this.config.webTransport.certPath, 'utf8');
    const privKey = readFileSync(this.config.webTransport.keyPath, 'utf8');
    const fingerprint256 = createHash('sha256')
      .update(new X509Certificate(cert).raw)
      .digest('hex');

    this.logger.log(
      `WebTransport certificate fingerprint256=${fingerprint256}`,
    );

    this.server = new Http3Server({
      host: this.config.webTransport.host,
      port: this.config.webTransport.port,
      secret: randomBytes(32).toString('hex'),
      cert,
      privKey,
      defaultDatagramsReadableMode: 'bytes',
    }) as Http3ServerInstance;

    this.server.setRequestCallback(async ({ header }) => {
      const headers = header;
      const path = headers[':path'];
      if (!path?.startsWith('/iot')) {
        throw new Error('unsupported WebTransport path');
      }
      const streamPath = path.split('?')[0] || '/iot';
      return {
        status: 200,
        path: streamPath,
        header: headers,
      };
    });

    await this.server.startServer();
    await this.server.ready;

    this.logger.log(
      `WebTransport server listening on ${this.config.webTransport.host}:${this.config.webTransport.port}`,
    );

    void this.acceptSessions();
  }

  async onModuleDestroy(): Promise<void> {
    await this.server?.stopServer();
  }

  private async acceptSessions(): Promise<void> {
    if (!this.server) {
      return;
    }

    const reader = this.server.sessionStream('/iot').getReader();

    while (true) {
      const { value: session, done } = await reader.read();
      if (done) {
        break;
      }

      const nodeId = this.resolveNodeId(session);
      if (!nodeId) {
        session.close({ closeCode: 4000, reason: 'missing nodeId' });
        continue;
      }

      this.registry.register(nodeId, session);
      void this.readDatagrams(nodeId, session);
      void this.readBidirectionalStreams(nodeId, session);
    }
  }

  private resolveNodeId(session: WebTransportSession): string | null {
    const path = session.header?.[':path'];
    const authority = session.header?.[':authority'] ?? 'localhost';
    if (!path) {
      return null;
    }

    const url = new URL(path, `https://${authority}`);
    return (
      url.searchParams.get('nodeId') ??
      url.searchParams.get('deviceId')
    );
  }

  private async readDatagrams(
    nodeId: string,
    session: WebTransportSession,
  ): Promise<void> {
    const reader = session.datagrams.readable.getReader();

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }

        const message = IoTMessageCodec.decode(value);
        if (message.payloadType !== 'telemetry') {
          this.logger.warn(
            `Ignoring non-telemetry datagram nodeId=${nodeId} payload=${message.payloadType}`,
          );
          continue;
        }

        if (message.nodeId !== nodeId) {
          this.logger.warn(
            `Telemetry node mismatch sessionNodeId=${nodeId} messageNodeId=${message.nodeId}`,
          );
        }

        await this.ingest.handleTransportTelemetry({
          deviceId: message.nodeId || nodeId,
          seq: message.telemetry.seq,
          soilMoisture: message.telemetry.soilMoisture,
          light: message.telemetry.light,
          temperature: message.telemetry.temperature,
          humidity: message.telemetry.humidity,
          timestamp: new Date(message.timestampUnixMs).toISOString(),
        });
      }
    } catch (error) {
      this.logger.error(
        `WebTransport datagram reader failed nodeId=${nodeId}: ${this.errorMessage(error)}`,
      );
    }
  }

  private async readBidirectionalStreams(
    nodeId: string,
    session: WebTransportSession,
  ): Promise<void> {
    const reader = session.incomingBidirectionalStreams.getReader();

    try {
      while (true) {
        const { value: stream, done } = await reader.read();
        if (done) {
          break;
        }

        const bytes = await this.readStream(stream.readable);
        const message = IoTMessageCodec.decode(bytes);

        if (message.payloadType === 'state_sync_request') {
          await this.writeStateSnapshot(
            message.nodeId || nodeId,
            message,
            stream,
          );
          continue;
        }

        if (message.payloadType === 'ack') {
          const ack = {
            nodeId: message.nodeId || nodeId,
            commandId: message.ack.commandId,
            success: message.ack.success,
            state: message.ack.state,
          };

          this.deviceCommandService.registerAck(ack);
          await this.ingest.handleTransportAck({
            deviceId: ack.nodeId,
            commandId: ack.commandId,
            success: ack.success,
            state: ack.state,
          });
          continue;
        }

        if (message.payloadType === 'heartbeat') {
          this.logger.debug(`Heartbeat received nodeId=${message.nodeId}`);
          continue;
        }

        this.logger.warn(
          `Ignoring unsupported bidirectional payload nodeId=${nodeId} payload=${message.payloadType}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `WebTransport bidirectional reader failed nodeId=${nodeId}: ${this.errorMessage(error)}`,
      );
    }
  }

  private async readStream(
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

    return Buffer.concat(chunks);
  }

  private async writeStateSnapshot(
    nodeId: string,
    message: Extract<IoTMessage, { payloadType: 'state_sync_request' }>,
    stream: { writable: WritableStream<Uint8Array> },
  ): Promise<void> {
    const state = await this.eventChainingService.synchronizeState({
      nodeId,
      lastSeenSeq: message.stateSyncRequest.lastSeenSeq,
      lastCommandId: message.stateSyncRequest.lastCommandId,
    });
    const writer = stream.writable.getWriter();

    await writer.write(
      IoTMessageCodec.encode({
        nodeId,
        timestampUnixMs: Date.now(),
        payloadType: 'state_snapshot',
        stateSnapshot: {
          state: state.state,
          remainingSeconds: state.remainingSeconds,
          latestCommandId: state.latestCommandId ?? '',
        },
      }),
    );
    await writer.close();
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
