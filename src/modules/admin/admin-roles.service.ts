import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AdminRoleEntity, AdminRoleDocument } from '../../database/schemas/admin-role.schema';
import { AdminUser, AdminUserDocument } from '../../database/schemas/admin-user.schema';
import {
  ADMIN_PERMISSIONS,
  DEFAULT_ROLES,
  SYSTEM_ADMIN_ROLE,
  type AdminPermission,
} from './admin-permissions';
import type { CreateRoleDto, UpdateRoleDto } from './dto/role.dto';

/** Як довго тримати ролі в пам'яті; зміни через цей сервіс скидають кеш одразу. */
const CACHE_TTL_MS = 60 * 1000;

export interface RolePermissionsResolver {
  permissionsFor(role: string): Promise<readonly AdminPermission[]>;
  nameFor?(role: string): Promise<string>;
}

@Injectable()
export class AdminRolesService implements OnApplicationBootstrap, RolePermissionsResolver {
  private readonly logger = new Logger(AdminRolesService.name);
  private cache: {
    at: number;
    map: Map<string, readonly AdminPermission[]>;
    names: Map<string, string>;
  } | null = null;

  constructor(
    @InjectModel(AdminRoleEntity.name) private readonly roles: Model<AdminRoleDocument>,
    @InjectModel(AdminUser.name) private readonly users: Model<AdminUserDocument>,
  ) {}

  /** Створює відсутні стандартні ролі. Наявні не перезаписуються (крім прав системної admin). */
  async onApplicationBootstrap() {
    try {
      for (const role of DEFAULT_ROLES) {
        const isSystem = role.key === SYSTEM_ADMIN_ROLE;
        const insert = { key: role.key, name: role.name, description: '' };
        await this.roles
          .updateOne(
            { key: role.key },
            isSystem
              ? {
                  $setOnInsert: insert,
                  $set: { isSystem: true, permissions: [...ADMIN_PERMISSIONS] },
                }
              : {
                  $setOnInsert: { ...insert, isSystem: false, permissions: [...role.permissions] },
                },
            { upsert: true },
          )
          .exec();
      }
      this.cache = null;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) {
        this.logger.error('Failed to seed admin roles', error as Error);
      }
    }
  }

  private async load() {
    if (this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) return this.cache;
    const docs = await this.roles.find().lean().exec();
    const map = new Map<string, readonly AdminPermission[]>(
      docs.map((d) => [d.key, d.key === SYSTEM_ADMIN_ROLE ? ADMIN_PERMISSIONS : d.permissions]),
    );
    if (!map.has(SYSTEM_ADMIN_ROLE)) map.set(SYSTEM_ADMIN_ROLE, ADMIN_PERMISSIONS);
    const names = new Map(docs.map((d) => [d.key, d.name]));
    this.cache = { at: Date.now(), map, names };
    return this.cache;
  }

  private async getMap(): Promise<Map<string, readonly AdminPermission[]>> {
    return (await this.load()).map;
  }

  async nameFor(role: string): Promise<string> {
    return (await this.load()).names.get(role) ?? role;
  }

  async permissionsFor(role: string): Promise<readonly AdminPermission[]> {
    if (role === SYSTEM_ADMIN_ROLE) return ADMIN_PERMISSIONS;
    return (await this.getMap()).get(role) ?? [];
  }

  async exists(role: string): Promise<boolean> {
    return (await this.getMap()).has(role);
  }

  private format(role: AdminRoleEntity, staffCount: number) {
    return {
      id: role._id.toString(),
      key: role.key,
      name: role.name,
      description: role.description ?? '',
      permissions: role.key === SYSTEM_ADMIN_ROLE ? [...ADMIN_PERMISSIONS] : role.permissions,
      isSystem: role.key === SYSTEM_ADMIN_ROLE || role.isSystem,
      staffCount,
      createdAt: role.createdAt,
      updatedAt: role.updatedAt,
    };
  }

  private async staffCounts(): Promise<Map<string, number>> {
    const grouped = (await this.users
      .aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }])
      .exec()) as { _id: string; count: number }[];
    return new Map(grouped.map((g) => [g._id, g.count]));
  }

  async list() {
    const [docs, counts] = await Promise.all([
      this.roles.find().sort({ isSystem: -1, createdAt: 1 }).lean().exec(),
      this.staffCounts(),
    ]);
    return {
      count: docs.length,
      results: docs.map((d) => this.format(d as AdminRoleEntity, counts.get(d.key) ?? 0)),
      permissions: [...ADMIN_PERMISSIONS],
    };
  }

  async create(dto: CreateRoleDto) {
    try {
      const role = await this.roles.create({
        key: dto.key,
        name: dto.name.trim(),
        description: dto.description?.trim() ?? '',
        permissions: Array.from(new Set(dto.permissions)),
        isSystem: false,
      });
      this.cache = null;
      return this.format(role, 0);
    } catch (error) {
      if ((error as { code?: number }).code === 11000)
        throw new ConflictException('role_key_taken');
      throw error;
    }
  }

  async update(id: string, dto: UpdateRoleDto) {
    const role = await this.roles.findById(id).exec();
    if (!role) throw new NotFoundException('role_not_found');
    if (role.key === SYSTEM_ADMIN_ROLE || role.isSystem) {
      throw new BadRequestException('system_role');
    }
    if (dto.name !== undefined) role.name = dto.name.trim();
    if (dto.description !== undefined) role.description = dto.description.trim();
    if (dto.permissions !== undefined) role.permissions = Array.from(new Set(dto.permissions));
    await role.save();
    this.cache = null;
    const counts = await this.staffCounts();
    return this.format(role, counts.get(role.key) ?? 0);
  }

  async remove(id: string) {
    const role = await this.roles.findById(id).exec();
    if (!role) throw new NotFoundException('role_not_found');
    if (role.key === SYSTEM_ADMIN_ROLE || role.isSystem) {
      throw new BadRequestException('system_role');
    }
    const assigned = await this.users.countDocuments({ role: role.key }).exec();
    if (assigned > 0) throw new ConflictException('role_in_use');
    await this.roles.deleteOne({ _id: role._id }).exec();
    this.cache = null;
    return { success: true };
  }
}
