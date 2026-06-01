import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { IoTMessageCodec } from '../webtransport/iot-message.codec';
import {
  DeviceCommandAck,
  DeviceControlAction,
  DeviceControlCommand,
} from './device-transport.types';
import { WebTransportSessionRegistry } from './webtransport-session.registry';

type PendingAck = {
  nodeId: string;
  commandId: string;
  token: symbol;
  resolve: (ack: DeviceCommandAck) => void;
};

@Injectable()
export class DeviceCommandService {
  private readonly logger = new Logger(DeviceCommandService.name);
  private readonly pendingAcks = new Map<string, PendingAck>();
  private readonly latestCommandIdByNode = new Map<string, string>();
  private readonly maxAttempts = 3;
  private readonly ackTimeoutMs = 3000;

  constructor(private readonly registry: WebTransportSessionRegistry) {}

  async sendControlCommand(input: {
    traceId: string;
    deviceId: string;
    action: DeviceControlAction;
    durationSeconds: number;
    now: Date;
    onCommandCreated?: (command: DeviceControlCommand) => Promise<void> | void;
  }): Promise<boolean> {
    const session = this.registry.get(input.deviceId);
    if (!session) {
      this.logger.warn(
        `Device command skipped; device is offline nodeId=${input.deviceId} action=${input.action}`,
      );
      return false;
    }

    const command = this.buildCommand(input);
    this.latestCommandIdByNode.set(command.nodeId, command.commandId);
    await input.onCommandCreated?.(command);

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      const ackPromise = this.waitForAck(command.nodeId, command.commandId);

      try {
        const streamAckPromise = this.writeCommandAndReadAck(session, command);
        this.logger.log(
          `Sent WebTransport command nodeId=${command.nodeId} commandId=${command.commandId} action=${command.action} attempt=${attempt}`,
        );

        const ack = await Promise.race([streamAckPromise, ackPromise]);
        if (ack?.success) {
          this.pendingAcks.delete(command.commandId);
          this.logger.log(
            `ACK received nodeId=${command.nodeId} commandId=${command.commandId} state=${ack.state}`,
          );
          return true;
        }

        this.logger.warn(
          `ACK timeout or failure nodeId=${command.nodeId} commandId=${command.commandId} attempt=${attempt}`,
        );
      } catch (error) {
        this.pendingAcks.delete(command.commandId);
        this.logger.error(
          `Failed to write command nodeId=${command.nodeId} commandId=${command.commandId} attempt=${attempt}: ${this.errorMessage(error)}`,
        );

        if (attempt === this.maxAttempts) {
          this.markFailed(command);
          return false;
        }

        continue;
      }
    }

    this.pendingAcks.delete(command.commandId);
    this.markFailed(command);
    return false;
  }

  registerAck(ack: DeviceCommandAck): void {
    const pending = this.pendingAcks.get(ack.commandId);
    if (!pending) {
      this.logger.warn(
        `Ignoring ACK without pending command nodeId=${ack.nodeId} commandId=${ack.commandId}`,
      );
      return;
    }

    if (pending.nodeId !== ack.nodeId) {
      this.logger.warn(
        `Ignoring ACK node mismatch expected=${pending.nodeId} actual=${ack.nodeId} commandId=${ack.commandId}`,
      );
      return;
    }

    pending.resolve(ack);
  }

  getLatestCommandId(nodeId: string): string {
    return this.latestCommandIdByNode.get(nodeId) ?? '';
  }

  private async writeCommandAndReadAck(
    session: {
      createBidirectionalStream(): Promise<{
        readable: ReadableStream<Uint8Array>;
        writable: WritableStream<Uint8Array>;
      }>;
    },
    command: DeviceControlCommand,
  ): Promise<DeviceCommandAck | null> {
    const stream = await session.createBidirectionalStream();
    const writer = stream.writable.getWriter();

    await writer.write(
      IoTMessageCodec.encode({
        nodeId: command.nodeId,
        timestampUnixMs: command.timestampUnixMs,
        payloadType: 'command',
        command: {
          commandId: command.commandId,
          action: command.action,
          durationSec: command.durationSec,
        },
      }),
    );
    await writer.close();

    return this.readAckFromStream(stream.readable, command);
  }

  private async readAckFromStream(
    stream: ReadableStream<Uint8Array>,
    command: DeviceControlCommand,
  ): Promise<DeviceCommandAck | null> {
    const bytes = await this.withTimeout(
      this.readStream(stream),
      this.ackTimeoutMs,
    );
    if (!bytes?.length) {
      return null;
    }

    const message = IoTMessageCodec.decode(bytes);
    if (message.payloadType !== 'ack') {
      this.logger.warn(
        `Ignoring non-ACK command response nodeId=${command.nodeId} commandId=${command.commandId} payload=${message.payloadType}`,
      );
      return null;
    }

    const ack: DeviceCommandAck = {
      nodeId: message.nodeId || command.nodeId,
      commandId: message.ack.commandId,
      success: message.ack.success,
      state: message.ack.state,
    };

    if (ack.commandId !== command.commandId) {
      this.logger.warn(
        `Ignoring ACK command mismatch expected=${command.commandId} actual=${ack.commandId}`,
      );
      return null;
    }

    return ack;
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

  private withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
  ): Promise<T | null> {
    let timeout: NodeJS.Timeout;
    const timeoutPromise = new Promise<null>((resolve) => {
      timeout = setTimeout(() => resolve(null), timeoutMs);
    });

    return Promise.race([promise, timeoutPromise]).finally(() => {
      clearTimeout(timeout);
    });
  }

  private waitForAck(
    nodeId: string,
    commandId: string,
  ): Promise<DeviceCommandAck | null> {
    return new Promise((resolve) => {
      const token = Symbol(commandId);
      const timeout = setTimeout(() => {
        const pending = this.pendingAcks.get(commandId);
        if (pending?.token === token) {
          this.pendingAcks.delete(commandId);
        }
        resolve(null);
      }, this.ackTimeoutMs);

      this.pendingAcks.set(commandId, {
        nodeId,
        commandId,
        token,
        resolve: (ack) => {
          clearTimeout(timeout);
          resolve(ack);
        },
      });
    });
  }

  private buildCommand(input: {
    deviceId: string;
    action: DeviceControlAction;
    durationSeconds: number;
    now: Date;
  }): DeviceControlCommand {
    const command: DeviceControlCommand = {
      commandId: randomUUID(),
      nodeId: input.deviceId,
      action: input.action,
      durationSec: Math.max(0, Math.floor(input.durationSeconds)),
      timestampUnixMs: input.now.getTime(),
    };

    if (input.action === 'start_pump' || input.action === 'stop_pump') {
      command.status =
        input.action === 'start_pump' ? 'pending_on' : 'pending_off';
      command.shouldIrrigate = input.action === 'start_pump';
    }

    return command;
  }

  private markFailed(command: DeviceControlCommand): void {
    this.logger.error(
      `ACTUATOR_COMMAND_FAILED nodeId=${command.nodeId} commandId=${command.commandId} action=${command.action}`,
    );
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
