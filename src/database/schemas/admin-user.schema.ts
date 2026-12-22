import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import type { AdminRole } from '../../modules/admin/admin-permissions';
import { AccountTelegram, AccountTelegramSchema } from './account.schema';

export type AdminUserDocument = AdminUser & Document;

/** Співробітник адмін-панелі. Окремо від акаунтів користувачів сайту. */
@Schema({ timestamps: true, collection: 'admin_users' })
export class AdminUser {
  _id: Types.ObjectId;

  @Prop({ required: true, unique: true, trim: true, lowercase: true })
  login: string;

  @Prop({ type: String, trim: true, default: '' })
  name: string;

  @Prop({ required: true, select: false })
  passwordHash: string;

  /** Ключ ролі з колекції admin_roles */
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  role: AdminRole;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  /** Лічильник невдалих входів і блокування зберігаються в базі, бо serverless-інстанси не ділять пам'ять. */
  @Prop({ type: Number, default: 0 })
  failedAttempts: number;

  @Prop({ type: Date, default: null })
  lockedUntil: Date | null;

  @Prop({ type: Date, default: null })
  lastLoginAt: Date | null;

  @Prop({ type: String, default: null })
  createdBy: string | null;

  /** Чат із ботом, куди співробітник отримує службові сповіщення (запити на модерацію). */
  @Prop({ type: AccountTelegramSchema })
  telegram?: AccountTelegram;

  createdAt: Date;
  updatedAt: Date;
}

export const AdminUserSchema = SchemaFactory.createForClass(AdminUser);
