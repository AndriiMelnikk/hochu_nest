import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TelegramLinkTokenDocument = HydratedDocument<TelegramLinkToken>;

/** Разовий код для підключення Telegram: у базі лише його хеш, MongoDB сама видаляє прострочені. */
@Schema({ collection: 'telegram_link_tokens', timestamps: { createdAt: true, updatedAt: false } })
export class TelegramLinkToken {
  _id: Types.ObjectId;

  /** Код користувача сайту. Заповнене або це поле, або adminUserId. */
  @Prop({ type: Types.ObjectId, ref: 'Account', index: true })
  accountId?: Types.ObjectId;

  /** Код співробітника адмінки: той самий бот, але окрема прив'язка. */
  @Prop({ type: Types.ObjectId, ref: 'AdminUser', index: true })
  adminUserId?: Types.ObjectId;

  @Prop({ required: true, unique: true })
  tokenHash: string;

  @Prop({ type: Date, required: true, expires: 0 })
  expiresAt: Date;
}

export const TelegramLinkTokenSchema = SchemaFactory.createForClass(TelegramLinkToken);
