import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  CLIENT_KINDS,
  type ClientKind,
  REQUEST_LOG_TTL_DAYS,
  ttlSeconds,
} from '../../modules/logs/logs.constants';

export type RequestLogDocument = HydratedDocument<RequestLog>;

/** Один HTTP-запит до API. Порожні поля не зберігаються, щоб колекція лишалась компактною. */
@Schema({ collection: 'request_logs', versionKey: false })
export class RequestLog {
  _id: Types.ObjectId;

  @Prop({ type: Date, required: true, expires: ttlSeconds(REQUEST_LOG_TTL_DAYS) })
  ts: Date;

  @Prop({ required: true })
  requestId: string;

  @Prop({ required: true })
  method: string;

  /** Шаблон маршруту (`/api/requests/:id`), щоб групувати однакові запити. */
  @Prop({ required: true })
  route: string;

  /** Фактичний шлях із query; значення токенів і кодів замасковані. */
  @Prop({ required: true })
  path: string;

  @Prop({ required: true })
  status: number;

  @Prop({ required: true })
  durationMs: number;

  @Prop({ required: true })
  ip: string;

  @Prop({ type: String, enum: CLIENT_KINDS, required: true })
  kind: ClientKind;

  @Prop({ type: Types.ObjectId })
  accountId?: Types.ObjectId;

  /** Логін співробітника для запитів до адмін-API. */
  @Prop()
  admin?: string;

  /** Сторінка сайту, з якої зроблено запит (заголовок X-Page або Referer). */
  @Prop()
  page?: string;

  @Prop()
  ua?: string;

  @Prop()
  browser?: string;

  @Prop()
  os?: string;

  @Prop()
  device?: string;

  @Prop()
  errorCode?: string;

  @Prop()
  errorMessage?: string;

  /** Для 5xx: посилання на групу помилок у `error_logs`. */
  @Prop()
  fingerprint?: string;
}

export const RequestLogSchema = SchemaFactory.createForClass(RequestLog);
RequestLogSchema.index({ ip: 1, ts: -1 });
RequestLogSchema.index({ accountId: 1, ts: -1 }, { sparse: true });
RequestLogSchema.index({ status: 1, ts: -1 });
