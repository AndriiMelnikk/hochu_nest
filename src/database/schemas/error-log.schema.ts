import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  ERROR_LOG_TTL_DAYS,
  ERROR_SOURCES,
  type ErrorSource,
  ttlSeconds,
} from '../../modules/logs/logs.constants';

export type ErrorLogDocument = HydratedDocument<ErrorLog>;

/**
 * Помилка: 5xx під час запиту (`http`), помилка чи попередження з коду бекенду поза запитом
 * (`app`: черги, крон, Telegram, пошта) або помилка JavaScript у браузері (`client`).
 * Однакові помилки мають однаковий `fingerprint` і в адмінці показуються однією групою.
 */
@Schema({ collection: 'error_logs', versionKey: false })
export class ErrorLog {
  _id: Types.ObjectId;

  @Prop({ type: Date, required: true, expires: ttlSeconds(ERROR_LOG_TTL_DAYS) })
  ts: Date;

  @Prop({ type: String, enum: ERROR_SOURCES, required: true })
  source: ErrorSource;

  @Prop({ type: String, enum: ['error', 'warn'], required: true })
  level: 'error' | 'warn';

  @Prop({ required: true })
  fingerprint: string;

  @Prop({ required: true })
  message: string;

  @Prop()
  name?: string;

  @Prop()
  stack?: string;

  /** Клас, що записав помилку (`NotificationDeliveryService`), або вид помилки браузера. */
  @Prop()
  context?: string;

  @Prop()
  code?: string;

  @Prop()
  status?: number;

  @Prop()
  method?: string;

  @Prop()
  route?: string;

  @Prop()
  path?: string;

  @Prop()
  page?: string;

  @Prop()
  ip?: string;

  @Prop({ type: Types.ObjectId })
  accountId?: Types.ObjectId;

  @Prop()
  admin?: string;

  @Prop()
  ua?: string;

  @Prop()
  browser?: string;

  @Prop()
  os?: string;

  @Prop()
  requestId?: string;
}

export const ErrorLogSchema = SchemaFactory.createForClass(ErrorLog);
ErrorLogSchema.index({ fingerprint: 1, ts: -1 });
ErrorLogSchema.index({ source: 1, ts: -1 });
