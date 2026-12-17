import { BadRequestException, ConflictException } from '@nestjs/common';
import { AdminRolesService } from './admin-roles.service';
import { ADMIN_PERMISSIONS } from './admin-permissions';

type R = {
  _id: { toString(): string };
  key: string;
  name: string;
  description: string;
  permissions: string[];
  isSystem: boolean;
  save: () => Promise<void>;
};

function build(roles: R[], staffRoles: string[] = []) {
  const exec = <T>(v: T) => ({
    exec: () => Promise.resolve(v),
    lean: () => ({ exec: () => Promise.resolve(v) }),
  });
  const roleModel = {
    find: jest.fn(() => ({ ...exec(roles), sort: () => exec(roles) })),
    findById: jest.fn((id: string) => exec(roles.find((r) => r._id.toString() === id) ?? null)),
    create: jest.fn((doc: Partial<R>) => {
      if (roles.some((r) => r.key === doc.key))
        return Promise.reject(Object.assign(new Error('dup'), { code: 11000 }));
      const r = {
        _id: { toString: () => `r${roles.length}` },
        save: () => Promise.resolve(),
        ...doc,
      } as R;
      roles.push(r);
      return Promise.resolve(r);
    }),
    deleteOne: jest.fn((q: { _id: { toString(): string } }) => {
      const i = roles.findIndex((r) => r._id.toString() === q._id.toString());
      if (i >= 0) roles.splice(i, 1);
      return exec({ deletedCount: i >= 0 ? 1 : 0 });
    }),
  };
  const userModel = {
    countDocuments: jest.fn((q: { role: string }) =>
      exec(staffRoles.filter((r) => r === q.role).length),
    ),
    aggregate: jest.fn(() => exec([])),
  };
  return new AdminRolesService(roleModel as never, userModel as never);
}

const role = (id: string, key: string, permissions: string[], isSystem = false): R => ({
  _id: { toString: () => id },
  key,
  name: key,
  description: '',
  permissions,
  isSystem,
  save: () => Promise.resolve(),
});

describe('AdminRolesService', () => {
  it('admin always has every permission; unknown roles have none', async () => {
    const svc = build([role('r0', 'admin', [], true), role('r1', 'moderator', ['users.block'])]);
    await expect(svc.permissionsFor('admin')).resolves.toEqual(ADMIN_PERMISSIONS);
    await expect(svc.permissionsFor('moderator')).resolves.toEqual(['users.block']);
    await expect(svc.permissionsFor('ghost')).resolves.toEqual([]);
  });

  it('refreshes permissions right after an update', async () => {
    const svc = build([role('r1', 'support', ['users.block'])]);
    await svc.permissionsFor('support');
    await svc.update('r1', { permissions: ['moderation.reports'] });
    await expect(svc.permissionsFor('support')).resolves.toEqual(['moderation.reports']);
  });

  it('protects the system role and roles still in use', async () => {
    const svc = build(
      [role('r0', 'admin', [], true), role('r1', 'moderator', []), role('r2', 'old', [])],
      ['moderator'],
    );
    await expect(svc.update('r0', { name: 'x' })).rejects.toThrow(BadRequestException);
    await expect(svc.remove('r0')).rejects.toThrow(BadRequestException);
    await expect(svc.remove('r1')).rejects.toThrow(ConflictException);
    await expect(svc.remove('r2')).resolves.toEqual({ success: true });
  });

  it('rejects duplicate role keys', async () => {
    const svc = build([role('r1', 'support', [])]);
    await expect(svc.create({ key: 'support', name: 'Support', permissions: [] })).rejects.toThrow(
      ConflictException,
    );
  });
});
