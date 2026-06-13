import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model } from 'mongoose';
import { EventBusService } from '../event-bus/event-bus.service';
import { ChainEventRecord } from '../event-bus/event-bus.types';
import { SystemLogsService } from '../system-logs/system-logs.service';
import { EventLogQueryDto } from './dto/event-log-query.dto';
import {
  ChainState,
  DeviceState,
  DeviceStateDocument,
} from '../../schemas/device-state.schema';
import { EventLog, EventLogDocument } from '../../schemas/event-log.schema';
import { EventChainingGateway } from './event-chaining.gateway';
import { DeviceCommandService } from '../device-transport/device-command.service';
import { DeviceControlCommand } from '../device-transport/device-transport.types';
import {
  CHAIN_EVENT_TYPES,
  MONITOR_LIGHT_THRESHOLD,
  MONITOR_MOISTURE_THRESHOLD,
  RECOVER_DURATION_MS,
  WATERING_DURATION_MS,
} from './constants/event-chaining.constant';
import {
  ChainDecisionResult,
  ConfirmWateringPayload,
  SensorDataPayload,
} from './interfaces/event-chaining.interface';

@Injectable()
export class EventChainingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventChainingService.name);
  private readonly unregisterHandlers: Array<() => void> = [];

  constructor(
    private readonly eventBusService: EventBusService,
    private readonly systemLogsService: SystemLogsService,
    private readonly eventChainingGateway: EventChainingGateway,
    private readonly deviceCommandService: DeviceCommandService,

    @InjectModel(DeviceState.name)
    private readonly deviceStateModel: Model<DeviceStateDocument>,

    @InjectModel(EventLog.name)
    private readonly eventLogModel: Model<EventLogDocument>,
  ) {}

  onModuleInit(): void {
    CHAIN_EVENT_TYPES.forEach((eventType) => {
      const unregister = this.eventBusService.on(
        eventType,
        (record: ChainEventRecord) => {
          this.systemLogsService.appendEvent(record);
        },
      );
      this.unregisterHandlers.push(unregister);
    });
  }

  onModuleDestroy(): void {
    this.unregisterHandlers.forEach((unregister) => unregister());
    this.unregisterHandlers.length = 0;
  }

  async processSensorData(payload: SensorDataPayload) {
    return this.runChainingPipeline(
      payload.deviceId,
      'EventChainingService.processSensorData',
      {
        moisture: payload.moisture,
        light: payload.light,
        deviceId: payload.deviceId,
        topic: payload.topic,
        telemetrySeq: payload.seq,
      },
      (state, now) => this.decideFromSensor(state, payload, now),
      (_, decision, traceId) => ({
        topic: payload.topic,
        moisture: payload.moisture,
        light: payload.light,
        metadata: {
          traceId,
          trigger: 'sensor-data',
          topic: payload.topic,
          telemetrySeq: payload.seq,
          durationSeconds: decision.durationSeconds,
        },
      }),
    );
  }

  async confirmWatering(payload: ConfirmWateringPayload) {
    return this.runChainingPipeline(
      payload.deviceId,
      'EventChainingService.confirmWatering',
      { confirmation: payload.state ?? 'WATERING done' },
      (state, now) => this.decideFromConfirm(state, payload, now),
      (_, decision, traceId) => ({
        metadata: {
          traceId,
          trigger: 'device/confirm',
          confirmation: payload.state,
          durationSeconds: decision.durationSeconds,
        },
      }),
    );
  }

  private async runChainingPipeline(
    deviceId: string,
    source: string,
    triggerData: Record<string, unknown>,
    decideFn: (state: DeviceStateDocument, now: Date) => ChainDecisionResult,
    buildLogPayload: (
      state: ChainState,
      decision: ChainDecisionResult,
      traceId: string,
      now: Date,
    ) => Partial<EventLog>,
  ) {
    const traceId = randomUUID();
    const now = new Date();

    this.emitChainEvent('SENSOR_RECEIVED', {
      traceId,
      deviceId,
      source,
      data: triggerData,
    });

    const currentState = await this.getOrCreateState(deviceId, now);
    if (typeof triggerData.telemetrySeq === 'number') {
      currentState.lastTelemetrySeq = Math.max(
        currentState.lastTelemetrySeq ?? 0,
        triggerData.telemetrySeq,
      );
    }
    const previousState = currentState.state;
    const previousRemainingSeconds = this.calculateRemainingSeconds(
      currentState,
      now,
    );
    const decision = decideFn(currentState, now);
    const persistedState = await this.persistState(
      currentState,
      decision.state,
      now,
    );
    const nextRemainingSeconds = this.calculateRemainingSeconds(
      persistedState,
      now,
    );

    this.logStateDecision({
      traceId,
      deviceId,
      source,
      triggerData,
      previousState,
      previousRemainingSeconds,
      nextState: persistedState.state,
      action: decision.action,
      decisionDurationSeconds: decision.durationSeconds,
      nextRemainingSeconds,
      wateringEndsAt: persistedState.wateringEndsAt,
      recoverEndsAt: persistedState.recoverEndsAt,
    });

    const log = await this.eventLogModel.create({
      deviceId,
      state: persistedState.state,
      action: decision.action,
      timestamp: now,
      ...buildLogPayload(persistedState.state, decision, traceId, now),
    });

    this.emitChainEvent('SENSOR_STORED', {
      traceId,
      deviceId,
      source,
      data: { eventLogId: log._id.toString() },
    });

    const response = {
      deviceId,
      state: persistedState.state,
      action: decision.action,
      duration: decision.durationSeconds,
      timestamp: now.toISOString(),
      message: decision.message,
    };

    this.emitChainEvent('CHAIN_STATE_CHANGED', {
      traceId,
      deviceId,
      source,
      data: response,
    });

    await this.emitActuatorAndRealtimeEvents({
      traceId,
      deviceId,
      state: persistedState.state,
      action: decision.action,
      durationSeconds: decision.durationSeconds,
      now,
    });

    return response;
  }

  async getDeviceState(deviceId: string) {
    const [stateDoc, latestLog] = await Promise.all([
      this.deviceStateModel.findOne({ deviceId }),
      this.eventLogModel.findOne({ deviceId }).sort({ timestamp: -1 }),
    ]);

    if (!stateDoc) {
      return {
        deviceId,
        exists: false,
        state: ChainState.MONITORING,
        action: 'none',
        remainingSeconds: 0,
        latestCommandId: this.deviceCommandService.getLatestCommandId(deviceId),
        lastTelemetrySeq: 0,
        stateStartedAt: null,
        wateringEndsAt: null,
        recoverEndsAt: null,
        latestEvent: latestLog
          ? {
              state: latestLog.state,
              action: latestLog.action,
              timestamp: latestLog.timestamp.toISOString(),
            }
          : null,
      };
    }

    const remainingSeconds = this.calculateRemainingSeconds(
      stateDoc,
      new Date(),
    );

    return {
      deviceId: stateDoc.deviceId,
      exists: true,
      state: stateDoc.state,
      action: latestLog?.action ?? 'none',
      remainingSeconds,
      latestCommandId:
        stateDoc.latestCommandId ??
        this.deviceCommandService.getLatestCommandId(deviceId),
      lastTelemetrySeq: stateDoc.lastTelemetrySeq ?? 0,
      stateStartedAt: stateDoc.stateStartedAt.toISOString(),
      wateringEndsAt: stateDoc.wateringEndsAt?.toISOString() ?? null,
      recoverEndsAt: stateDoc.recoverEndsAt?.toISOString() ?? null,
      latestEvent: latestLog
        ? {
            state: latestLog.state,
            action: latestLog.action,
            timestamp: latestLog.timestamp.toISOString(),
          }
        : null,
    };
  }

  async synchronizeState(input: {
    nodeId: string;
    lastSeenSeq: number;
    lastCommandId: string;
  }) {
    const snapshot = await this.getDeviceState(input.nodeId);
    const serverLastSeq =
      'lastTelemetrySeq' in snapshot
        ? Number(snapshot.lastTelemetrySeq ?? 0)
        : 0;
    const serverLatestCommandId =
      'latestCommandId' in snapshot ? String(snapshot.latestCommandId ?? '') : '';

    if (input.lastSeenSeq < serverLastSeq) {
      this.logger.warn(
        `StateSync telemetry gap nodeId=${input.nodeId} gatewayLastSeenSeq=${input.lastSeenSeq} serverLastTelemetrySeq=${serverLastSeq}`,
      );
    }

    if (
      serverLatestCommandId &&
      input.lastCommandId &&
      input.lastCommandId !== serverLatestCommandId
    ) {
      this.logger.warn(
        `StateSync command mismatch nodeId=${input.nodeId} gatewayLastCommandId=${input.lastCommandId} serverLatestCommandId=${serverLatestCommandId}`,
      );
    }

    return snapshot;
  }

  async getEventLogs(query: EventLogQueryDto): Promise<unknown[]> {
    const filter: Record<string, unknown> = {};

    if (query.deviceId) {
      filter['deviceId'] = query.deviceId;
    }

    if (query.topic) {
      filter['topic'] = query.topic;
    }

    if (query.state) {
      filter['state'] = query.state;
    }

    if (query.action) {
      filter['action'] = query.action;
    }

    return this.eventLogModel
      .find(filter)
      .sort({ timestamp: -1 })
      .limit(query.limit)
      .lean()
      .exec();
  }
  private decideFromSensor(
    currentState: DeviceStateDocument,
    payload: SensorDataPayload,
    now: Date,
  ): ChainDecisionResult {
    if (currentState.state === ChainState.WATERING) {
      const wateringEndsAt =
        currentState.wateringEndsAt ??
        new Date(currentState.stateStartedAt.getTime() + WATERING_DURATION_MS);
      const remainingMs = wateringEndsAt.getTime() - now.getTime();

      if (remainingMs > 0) {
        return {
          state: ChainState.WATERING,
          action: 'none',
          durationSeconds: Math.ceil(remainingMs / 1000),
          message: 'Đang tưới. Chờ xác nhận kết thúc WATERING.',
        };
      }

      return {
        state: ChainState.RECOVERY,
        action: 'stop_pump',
        durationSeconds: RECOVER_DURATION_MS / 1000,
        message: 'Hết thời gian tưới, chuyển sang RECOVERY.',
      };
    }

    if (currentState.state === ChainState.RECOVERY) {
      const recoverEndsAt =
        currentState.recoverEndsAt ??
        new Date(currentState.stateStartedAt.getTime() + RECOVER_DURATION_MS);
      const remainingMs = recoverEndsAt.getTime() - now.getTime();

      if (remainingMs > 0) {
        return {
          state: ChainState.RECOVERY,
          action: 'none',
          durationSeconds: Math.ceil(remainingMs / 1000),
          message: 'RECOVERY đang chạy để sensor ổn định.',
        };
      }

      return {
        state: ChainState.MONITORING,
        action: 'none',
        durationSeconds: 0,
        message: 'Hoàn tất RECOVERY, quay lại MONITORING.',
      };
    }

    if (
      payload.moisture < MONITOR_MOISTURE_THRESHOLD &&
      payload.light > MONITOR_LIGHT_THRESHOLD
    ) {
      return {
        state: ChainState.WATERING,
        action: 'start_pump',
        durationSeconds: WATERING_DURATION_MS / 1000,
        message: 'Điều kiện đạt ngưỡng, bắt đầu WATERING.',
      };
    }

    return {
      state: ChainState.MONITORING,
      action: 'none',
      durationSeconds: 0,
      message: 'Điều kiện chưa đạt, tiếp tục MONITORING.',
    };
  }

  private decideFromConfirm(
    currentState: DeviceStateDocument,
    payload: ConfirmWateringPayload,
    now: Date,
  ): ChainDecisionResult {
    const confirmation = payload.state ?? 'WATERING done';

    if (currentState.state === ChainState.MONITORING) {
      return {
        state: currentState.state,
        action: 'none',
        durationSeconds: 0,
        message: 'Thiết bị không ở trạng thái WATERING/RECOVERY để xác nhận.',
      };
    }

    if (currentState.state === ChainState.RECOVERY) {
      if (confirmation !== 'RECOVERY done') {
        return {
          state: ChainState.RECOVERY,
          action: 'none',
          durationSeconds: this.calculateRemainingSeconds(currentState, now),
          message:
            'Bỏ qua xác nhận không thuộc RECOVERY, tiếp tục chờ sensor ổn định.',
        };
      }

      return {
        state: ChainState.MONITORING,
        action: 'none',
        durationSeconds: 0,
        message: 'Thiết bị xác nhận đã recovery xong, chuyển sang MONITORING.',
      };
    }

    if (confirmation === 'RECOVERY done') {
      return {
        state: ChainState.WATERING,
        action: 'none',
        durationSeconds: this.calculateRemainingSeconds(currentState, now),
        message:
          'Bỏ qua xác nhận RECOVERY sớm khi thiết bị vẫn đang WATERING.',
      };
    }

    return {
      state: ChainState.RECOVERY,
      action: 'recover',
      durationSeconds: RECOVER_DURATION_MS / 1000,
      message: 'Thiết bị xác nhận đã tưới xong, chuyển sang RECOVERY.',
    };
  }

  private async getOrCreateState(deviceId: string, now: Date) {
    const existing = await this.deviceStateModel.findOne({ deviceId });
    if (existing) {
      return existing;
    }

    return this.deviceStateModel.create({
      deviceId,
      state: ChainState.MONITORING,
      stateStartedAt: now,
    });
  }

  private async persistState(
    currentState: DeviceStateDocument,
    nextState: ChainState,
    now: Date,
  ) {
    if (currentState.state === nextState) {
      if (currentState.isModified()) {
        return currentState.save();
      }

      return currentState;
    }

    currentState.state = nextState;
    currentState.stateStartedAt = now;

    if (nextState === ChainState.WATERING) {
      currentState.wateringEndsAt = new Date(
        now.getTime() + WATERING_DURATION_MS,
      );
      currentState.recoverEndsAt = undefined;
    } else if (nextState === ChainState.RECOVERY) {
      currentState.recoverEndsAt = new Date(
        now.getTime() + RECOVER_DURATION_MS,
      );
      currentState.wateringEndsAt = undefined;
    } else {
      currentState.wateringEndsAt = undefined;
      currentState.recoverEndsAt = undefined;
    }

    return currentState.save();
  }

  private logStateDecision(input: {
    traceId: string;
    deviceId: string;
    source: string;
    triggerData: Record<string, unknown>;
    previousState: ChainState;
    previousRemainingSeconds: number;
    nextState: ChainState;
    action: string;
    decisionDurationSeconds: number;
    nextRemainingSeconds: number;
    wateringEndsAt?: Date;
    recoverEndsAt?: Date;
  }): void {
    const moisture = this.formatLogValue(input.triggerData.moisture);
    const light = this.formatLogValue(input.triggerData.light);
    const telemetrySeq = this.formatLogValue(input.triggerData.telemetrySeq);
    const transition =
      input.previousState === input.nextState
        ? input.nextState
        : `${input.previousState}->${input.nextState}`;

    this.logger.log(
      [
        '[STATE]',
        `nodeId=${input.deviceId}`,
        `transition=${transition}`,
        `current=${input.previousState}`,
        `currentRemaining=${input.previousRemainingSeconds}s`,
        `next=${input.nextState}`,
        `nextRemaining=${input.nextRemainingSeconds}s`,
        `action=${input.action}`,
        `duration=${input.decisionDurationSeconds}s`,
        `moisture=${moisture}`,
        `light=${light}`,
        `seq=${telemetrySeq}`,
        `wateringEndsAt=${input.wateringEndsAt?.toISOString() ?? 'none'}`,
        `recoverEndsAt=${input.recoverEndsAt?.toISOString() ?? 'none'}`,
        `source=${input.source}`,
        `traceId=${input.traceId}`,
      ].join(' '),
    );
  }

  private formatLogValue(value: unknown): string {
    if (value === undefined || value === null) {
      return 'none';
    }

    return String(value);
  }

  private async persistLatestCommand(
    deviceId: string,
    command: DeviceControlCommand,
  ): Promise<void> {
    await this.deviceStateModel.updateOne(
      { deviceId },
      {
        $set: {
          latestCommandId: command.commandId,
          updatedAt: new Date(command.timestampUnixMs),
        },
      },
      { upsert: false },
    );
  }

  private async emitActuatorAndRealtimeEvents(input: {
    traceId: string;
    deviceId: string;
    state: ChainState;
    action: string;
    durationSeconds: number;
    now: Date;
  }) {
    if (input.action === 'start_pump' || input.action === 'stop_pump') {
      const eventType =
        input.action === 'start_pump'
          ? 'ACTUATOR_COMMAND_ISSUED'
          : 'ACTUATOR_COMMAND_CONFIRMED';

      this.emitChainEvent(eventType, {
        traceId: input.traceId,
        deviceId: input.deviceId,
        source: 'EventChainingService.emitActuatorAndRealtimeEvents',
        data: {
          command: input.action,
          state: input.state,
          durationSeconds: input.durationSeconds,
        },
      });

      void this.deviceCommandService.sendControlCommand({
        traceId: input.traceId,
        deviceId: input.deviceId,
        action: input.action,
        durationSeconds: input.durationSeconds,
        now: input.now,
        onCommandCreated: (command) =>
          this.persistLatestCommand(input.deviceId, command),
      });
    }

    if (input.action === 'recover') {
      void this.deviceCommandService.sendControlCommand({
        traceId: input.traceId,
        deviceId: input.deviceId,
        action: input.action,
        durationSeconds: input.durationSeconds,
        now: input.now,
        onCommandCreated: (command) =>
          this.persistLatestCommand(input.deviceId, command),
      });
    }

    // Cập nhật trạng thái realtime qua WebSockets cho Frontend
    this.eventChainingGateway.publishState({
      deviceId: input.deviceId,
      state: input.state,
      action: input.action,
      durationSeconds: input.durationSeconds,
      timestamp: input.now.toISOString(),
    });

    // Ghi log xác nhận đã đẩy dữ liệu lên Frontend
    this.emitChainEvent('FRONTEND_DISPLAYED', {
      traceId: input.traceId,
      deviceId: input.deviceId,
      source: 'EventChainingService.emitActuatorAndRealtimeEvents',
      data: {
        state: input.state,
        action: input.action,
        durationSeconds: input.durationSeconds,
      },
    });
  }

  private calculateRemainingSeconds(state: DeviceStateDocument, now: Date) {
    if (state.state === ChainState.WATERING && state.wateringEndsAt) {
      const diff = state.wateringEndsAt.getTime() - now.getTime();
      return Math.max(0, Math.ceil(diff / 1000));
    }

    if (state.state === ChainState.RECOVERY && state.recoverEndsAt) {
      const diff = state.recoverEndsAt.getTime() - now.getTime();
      return Math.max(0, Math.ceil(diff / 1000));
    }

    return 0;
  }

  private emitChainEvent(
    eventType: string,
    payload: {
      traceId: string;
      deviceId?: string;
      source: string;
      data?: Record<string, unknown>;
    },
  ) {
    this.eventBusService.emit(eventType, payload);
  }
}
