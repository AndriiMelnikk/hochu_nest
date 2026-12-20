import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  SECURITY_EVENT_TTL_DAYS,
  SECURITY_EVENT_TYPES,
  type SecurityEventType,
  ttlSeconds,
} from '../../modules/logs/logs.constants';

export type SecurityEventDocument = HydratedDocument<SecurityEvent>;

/** Подія безпеки: входи, невдалі спроби, перевищення лімітів, підроблені токени тощо. */
@Schema({ collection: 'security_events', versionKey: false })
export class SecurityEvent {
  _id: Types.ObjectId;

  @Prop({ type: Date, required: true, expires: ttlSeconds(SECURITY_EVENT_TTL_DAYS) })
  ts: Date;

  @Prop({ type: String, enum: SECURITY_EVENT_TYPES, required: true })
  type: SecurityEventType;

  @Prop({ required: true })
  ip: string;

  @Prop({ type: Types.ObjectId })
  accountId?: Types.ObjectId;

  /** Email, з яким намагалися увійти чи скинути пароль. */
  @Prop()
  email?: string;

  /** Логін адмінки, з яким намагалися увійти. */
  @Prop()
  admin?: string;

  @Prop()
  method?: string;

  @Prop()
  route?: string;

  @Prop()
  status?: number;

  @Prop()
  reason?: string;

  @Prop()
  ua?: string;

  @Prop()
  requestId?: string;
}

export const SecurityEventSchema = SchemaFactory.createForClass(SecurityEvent);
SecurityEventSchema.index({ type: 1, ts: -1 });
SecurityEventSchema.index({ ip: 1, ts: -1 });
SecurityEventSchema.index({ email: 1, ts: -1 }, { sparse: true });
