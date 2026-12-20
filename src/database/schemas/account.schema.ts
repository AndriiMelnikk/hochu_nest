import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type AccountDocument = HydratedDocument<Account>;

/** Чат із ботом сповіщень, до якого прив'язаний акаунт. */
@Schema({ _id: false })
export class AccountTelegram {
  @Prop({ required: true })
  chatId: string;

  @Prop({ type: String, default: null })
  username: string | null;

  @Prop({ type: Date, required: true })
  linkedAt: Date;
}

export const AccountTelegramSchema = SchemaFactory.createForClass(AccountTelegram);

@Schema({ timestamps: true })
export class Account {
  _id: Types.ObjectId;

  @Prop({ required: true, lowercase: true, trim: true })
  email: string;

  @Prop({ required: false })
  password?: string;

  /** Немає поля, поки акаунт не прив'язаний до Google: null зламав би унікальний sparse-індекс. */
  @Prop({ type: String })
  googleId?: string;

  @Prop({ type: Boolean, default: false })
  isAdmin: boolean;

  /** Секрет: вибирається з бази лише явно, через `.select('+resetPasswordToken')`. */
  @Prop({ select: false })
  resetPasswordToken?: string;

  @Prop({ select: false })
  resetPasswordExpires?: Date;

  @Prop({ type: AccountTelegramSchema })
  telegram?: AccountTelegram;

  /** Мова інтерфейсу, якою людина користується: нею пишуться пошта й Telegram. */
  @Prop({ type: String, enum: ['uk', 'en'] })
  locale?: 'uk' | 'en';

  createdAt: Date;
  updatedAt: Date;
}

export const AccountSchema = SchemaFactory.createForClass(Account);

AccountSchema.index({ email: 1 }, { unique: true });
AccountSchema.index({ googleId: 1 }, { unique: true, sparse: true });
AccountSchema.index({ 'telegram.chatId': 1 }, { sparse: true });
