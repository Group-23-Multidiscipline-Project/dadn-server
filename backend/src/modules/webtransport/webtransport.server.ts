import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { ConfigService } from '../config/config.service';
import { DeviceIngestService } from '../device-ingest/device-ingest.service';
import { WebTransportSessionRegistry } from '../device-transport/webtransport-session.registry';
import { EventChainingService } from '../event-chaining/event-chaining.service';
import {
  WebTransportAckMessage,
  WebTransportStateSyncRequest,
  WebTransportTelemetryMessage,
} from './webtransport.types';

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
    writable: WritableStream<Uint8Array>;
  }>;
  close(closeInfo?: { closeCode: number; reason: string }): void;
};

type Http3ServerInstance = {
  ready: Promise<unknown>;
  startServer(): void | Promise<void>;
  stopServer(): void | Promise<void>;
  setRequestCallback(
    callback: (headers: Record<string, string>) => Record<string, string>,
  ): void;
  sessionStream(path: string): ReadableStream<WebTransportSession>;
};

@Injectable()
export class WebTransportServerService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(WebTransportServerService.name);
  private readonly decoder = new TextDecoder();
  private readonly encoder = new TextEncoder();
  private server?: Http3ServerInstance;

  constructor(
    private readonly config: ConfigService,
    private readonly registry: WebTransportSessionRegistry,
    private readonly ingest: DeviceIngestService,
    private readonly eventChainingService: EventChainingService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.config.webTransport.enabled) {
      this.logger.log('WebTransport server is disabled');
      return;
    }

    const { Http3Server } = await import('@fails-components/webtransport');
    await import('@fails-components/webtransport-transport-http3-quiche');

    this.server = new Http3Server({
      host: this.config.webTransport.host,
      port: this.config.webTransport.port,
      secret: randomBytes(32).toString('hex'),
      cert: readFileSync(this.config.webTransport.certPath),
      privKey: readFileSync(this.config.webTransport.keyPath),
    }) as Http3ServerInstance;

    this.server.setRequestCallback((headers) => {
      const path = headers[':path'];
      if (!path?.startsWith('/iot')) {
        throw new Error('unsupported WebTransport path');
      }
      return headers;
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

      const deviceId = this.resolveDeviceId(session);
      if (!deviceId) {
        session.close({ closeCode: 4000, reason: 'missing deviceId' });
        continue;
      }

      this.registry.register(deviceId, session);
      void this.readDatagrams(deviceId, session);
      void this.readBidirectionalStreams(deviceId, session);
    }
  }

  private resolveDeviceId(session: WebTransportSession): string | null {
    const path = session.header?.[':path'];
    const authority = session.header?.[':authority'] ?? 'localhost';
    if (!path) {
      return null;
    }

    const url = new URL(path, `https://${authority}`);
    return url.searchParams.get('deviceId');
  }

  private async readDatagrams(
    deviceId: string,
    session: WebTransportSession,
  ): Promise<void> {
    const reader = session.datagrams.readable.getReader();

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }

        const message = this.decodeMessage<WebTransportTelemetryMessage>(value);
        if (message.type !== 'telemetry') {
          this.logger.warn(
            `Ignoring non-telemetry datagram deviceId=${deviceId} type=${message.type}`,
          );
          continue;
        }

        await this.ingest.handleTransportTelemetry({
          ...message,
          deviceId: message.deviceId ?? deviceId,
        });
      }
    } catch (error) {
      this.logger.error(
        `WebTransport datagram reader failed deviceId=${deviceId}: ${this.errorMessage(error)}`,
      );
    }
  }

  private async readBidirectionalStreams(
    deviceId: string,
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
        const message = this.decodeMessage<
          WebTransportAckMessage | WebTransportStateSyncRequest
        >(bytes);

        if (message.type === 'state_sync') {
          await this.writeStateSnapshot(message.deviceId ?? deviceId, stream);
          continue;
        }

        if (message.type !== 'ack' && message.type !== 'status') {
          this.logger.warn(
            `Ignoring unsupported bidirectional message deviceId=${deviceId} type=${message.type}`,
          );
          continue;
        }

        await this.ingest.handleTransportAck({
          ...message,
          deviceId: message.deviceId ?? deviceId,
        });
      }
    } catch (error) {
      this.logger.error(
        `WebTransport bidirectional reader failed deviceId=${deviceId}: ${this.errorMessage(error)}`,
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

  private decodeMessage<T>(bytes: Uint8Array): T {
    return JSON.parse(this.decoder.decode(bytes)) as T;
  }

  private async writeStateSnapshot(
    deviceId: string,
    stream: { writable: WritableStream<Uint8Array> },
  ): Promise<void> {
    const state = await this.eventChainingService.getDeviceState(deviceId);
    const writer = stream.writable.getWriter();

    await writer.write(
      this.encoder.encode(
        JSON.stringify({
          type: 'state_snapshot',
          ...state,
          timestamp: new Date().toISOString(),
        }),
      ),
    );
    await writer.close();
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
