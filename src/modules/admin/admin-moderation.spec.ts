import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { AdminProposalsService } from './admin-proposals.service';
import { AdminUsersService, isProfileBlocked } from './admin-users.service';

const exec = <T>(v: T) => ({ exec: () => Promise.resolve(v) });

describe('AdminUsersService.block', () => {
  const build = (exists = true) => {
    const updateMany = jest.fn(() => exec({ modifiedCount: 2 }));
    const svc = new AdminUsersService(
      { exists: () => exec(exists ? { _id: 'a' } : null) } as never,
      { updateMany } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { svc, updateMany };
  };
  const accountId = new Types.ObjectId().toString();

  it('blocks every profile of the account for the chosen duration', async () => {
    const { svc, updateMany } = build();
    const before = Date.now();
    const res = await svc.block(accountId, '7d', '  spam  ', 'mod1');
    const until = res.blockedUntil!.getTime() - before;
    expect(until).toBeGreaterThanOrEqual(7 * 86_400_000 - 1000);
    expect(until).toBeLessThanOrEqual(7 * 86_400_000 + 1000);
    expect(updateMany).toHaveBeenCalledWith(
      { accountId: new Types.ObjectId(accountId) },
      {
        $set: expect.objectContaining({ isBlocked: true, blockReason: 'spam', blockedBy: 'mod1' }),
      },
    );
  });

  it('uses null for a permanent block and 404 for unknown accounts', async () => {
    await expect(build().svc.block(accountId, 'permanent', 'fraud', 'm')).resolves.toMatchObject({
      blockedUntil: null,
    });
    await expect(build(false).svc.block(accountId, '24h', 'x', 'm')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('treats an expired block as not blocked', () => {
    const p = { _id: new Types.ObjectId(), accountId: new Types.ObjectId(), type: 'buyer' };
    expect(isProfileBlocked({ ...p, isBlocked: true, blockedUntil: null })).toBe(true);
    expect(
      isProfileBlocked({ ...p, isBlocked: true, blockedUntil: new Date(Date.now() - 1) }),
    ).toBe(false);
  });
});

describe('AdminProposalsService.hide / restore', () => {
  const build = (doc: Record<string, unknown> | null, exists = true) => {
    const requests = { updateOne: jest.fn(() => exec({})) };
    const svc = new AdminProposalsService(
      {
        findOneAndUpdate: jest.fn(() => exec(doc)),
        exists: () => exec(exists ? {} : null),
      } as never,
      requests as never,
      {} as never,
    );
    return { svc, requests };
  };
  const id = new Types.ObjectId().toString();
  const requestId = new Types.ObjectId();

  it('requires a reason', async () => {
    await expect(build(null).svc.hide(id, 'no', 'm')).rejects.toThrow(BadRequestException);
  });

  it('removes a pending proposal from the request counters and adds it back on restore', async () => {
    const { svc, requests } = build({ status: 'pending', requestId });
    await svc.hide(id, 'contacts in text', 'm');
    expect(requests.updateOne).toHaveBeenLastCalledWith(
      { _id: requestId },
      { $inc: { proposalsCount: -1, pendingProposalsCount: -1 } },
    );
    await svc.restore(id, 'm');
    expect(requests.updateOne).toHaveBeenLastCalledWith(
      { _id: requestId },
      { $inc: { proposalsCount: 1, pendingProposalsCount: 1 } },
    );
  });

  it('409 when already hidden, 404 when missing', async () => {
    await expect(build(null).svc.hide(id, 'contacts in text', 'm')).rejects.toThrow(
      ConflictException,
    );
    await expect(build(null, false).svc.restore(id, 'm')).rejects.toThrow(NotFoundException);
  });
});
