import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import { ADMIN_PERMISSIONS, type AdminPermission } from '../../modules/admin/admin-permissions';

export type AdminRoleDocument = AdminRoleEntity & Document;

/** Роль персоналу адмінки: набір прав. `key` зберігається в `admin_users.role`. */
@Schema({ timestamps: true, collection: 'admin_roles' })
export class AdminRoleEntity {
  _id: Types.ObjectId;

  @Prop({ required: true, unique: true, trim: true, lowercase: true })
  key: string;

  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ type: String, trim: true, default: '' })
  description: string;

  @Prop({ type: [String], enum: ADMIN_PERMISSIONS, default: [] })
  permissions: AdminPermission[];

  @Prop({ type: Boolean, default: false })
  isSystem: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export const AdminRoleSchema = SchemaFactory.createForClass(AdminRoleEntity);
