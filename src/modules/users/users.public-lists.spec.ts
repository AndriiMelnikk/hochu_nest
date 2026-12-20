import { Types } from 'mongoose';
import { UsersService } from './users.service';
import { RequestStatus } from '../../database/schemas/request.schema';

function model() {
  const seen: { filter?: Record<string, any>; select?: string } = {};
  const chain: any = {
    select: (fields: string) => {
      seen.select = fields;
      return chain;
    },
    populate: () => chain,
    sort: () => chain,
    exec: () => Promise.resolve([]),
  };
  return {
    seen,
    find: (filter: Record<string, any>) => {
      seen.filter = filter;
      return chain;
    },
    countDocuments: () => ({ exec: () => Promise.resolve(0) }),
  };
}

describe('UsersService public profile lists', () => {
  const profileId = new Types.ObjectId().toString();

  function setup() {
    const requests = model();
    const proposals = model();
    const service = new UsersService(
      {} as never,
      {} as never,
      requests as never,
      proposals as never,
      {} as never,
      {} as never,
    );
    return { service, requests, proposals };
  }

  it('hides requests that are waiting for moderation or were rejected', async () => {
    const { service, requests } = setup();
    await service.getProfileRequests(profileId);
    expect(requests.seen.filter?.status).toEqual({
      $nin: [RequestStatus.PENDING, RequestStatus.REJECTED],
    });
    expect(requests.seen.select).toContain('-moderationLog');

    await service.getProfileRequests(profileId, RequestStatus.REJECTED);
    expect(requests.seen.filter?.status).toEqual({ $in: [] });

    await service.getProfileRequests(profileId, RequestStatus.ACTIVE);
    expect(requests.seen.filter?.status).toBe(RequestStatus.ACTIVE);
  });

  it('hides proposals hidden by moderation and the moderation details', async () => {
    const { service, proposals } = setup();
    await service.getProfileProposals(profileId);
    expect(proposals.seen.filter?.hiddenByModeration).toEqual({ $ne: true });
    expect(proposals.seen.select).toContain('-moderationReason');
  });
});
