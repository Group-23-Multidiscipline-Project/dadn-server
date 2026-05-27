import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type DeviceSystemLogDocument = HydratedDocument<DeviceSystemLog>;

@Schema({ collection: 'device_system_logs', versionKey: false })
export class DeviceSystemLog {
  @Prop({ required: true })
  level: 'debug' | 'info' | 'warn' | 'error';

  @Prop({ required: true })
  message: string;

  @Prop()
  topic?: string;

  @Prop({ type: Object })
  payload?: Record<string, unknown>;

  @Prop({ required: true, default: () => new Date() })
  timestamp: Date;
}

export const DeviceSystemLogSchema =
  SchemaFactory.createForClass(DeviceSystemLog);

DeviceSystemLogSchema.index({ timestamp: -1 });
DeviceSystemLogSchema.index({ level: 1, timestamp: -1 });
