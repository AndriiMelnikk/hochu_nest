import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { ProposalsService } from './proposals.service';
import {
  Proposal,
  ProposalDocument,
  ProposalSchema,
  ProposalStatus,
} from '../../database/schemas/proposal.schema';
import {
  Request,
  RequestDocument,
  RequestSchema,
  RequestStatus,
} from '../../database/schemas/request.schema';
import { Profile, ProfileDocument, ProfileSchema } from '../../database/schemas/profile.schema';
import { Account, AccountSchema } from '../../database/schemas/account.schema';

/**
 * Перевірка угод на справжній MongoDB з транзакціями (потрібен replica set).
 * Запуск: MONGO_TEST_URI="mongodb://127.0.0.1:27027/shukayu_test?directConnection=true" npx jest deals
 * Без MONGO_TEST_URI набір пропускається, щоб не ламати збірку без бази.
 */
const uri = process.env.MONGO_TEST_URI;
const describeWithDb = uri ? describe : describe.skip;

describeWithDb('Deals on a real MongoDB', () => {
  let connection: Connection;
  let proposals: Model<ProposalDocument>;
  let requests: Model<RequestDocument>;
  let profiles: Model<ProfileDocument>;
  let service: ProposalsService;
  const notifications = { dispatch: jest.fn().mockResolvedValue(undefined) };

  const buyerId = new Types.ObjectId();
  const sellerA = new Types.ObjectId();
  const sellerB = new Types.ObjectId();

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(uri!, { dbName: 'shukayu_test_deals' })
      .asPromise();
    proposals = connection.model(
      Proposal.name,
      ProposalSchema,
    ) as unknown as Model<ProposalDocument>;
    requests = connection.model(Request.name, RequestSchema) as unknown as Model<RequestDocument>;
    profiles = connection.model(Profile.name, ProfileSchema) as unknown as Model<ProfileDocument>;
    await Promise.all([proposals.createCollection(), requests.createCollection()]);
    await profiles.createCollection();

    const i18n = { t: (key: string) => key };
    service = new ProposalsService(
      connection,
      proposals,
      requests,
      profiles,
      { awardXp: jest.fn().mockResolvedValue(undefined) } as never,
      { checkAndUnlockAchievements: jest.fn().mockResolvedValue(undefined) } as never,
      notifications as never,
      i18n as never,
      { assertKnownUrls: jest.fn(), confirmUploads: jest.fn() } as never,
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await Promise.all([
      proposals.collection.deleteMany({}),
      requests.collection.deleteMany({}),
      profiles.collection.deleteMany({}),
    ]);
    await profiles.collection.insertMany(
      [buyerId, sellerA, sellerB].map((_id) => ({
        _id,
        accountId: new Types.ObjectId(),
        type: _id === buyerId ? 'buyer' : 'seller',
        name: 'Test',
        completedDeals: 0,
      })),
    );
  });

  async function seedRequest(status = RequestStatus.ACTIVE) {
    const requestId = new Types.ObjectId();
    await requests.collection.insertOne({
      _id: requestId,
      title: 'Купити ноутбук',
      buyerId,
      status,
      pendingProposalsCount: 2,
      rejectedProposalsCount: 0,
    });
    const [a, b] = [new Types.ObjectId(), new Types.ObjectId()];
    await proposals.collection.insertMany([
      { _id: a, requestId, sellerId: sellerA, status: ProposalStatus.PENDING, title: 'A' },
      { _id: b, requestId, sellerId: sellerB, status: ProposalStatus.PENDING, title: 'B' },
    ]);
    return { requestId, a: a.toString(), b: b.toString() };
  }

  it('two accepts at once: exactly one deal, the other proposal is rejected', async () => {
    const { requestId, a, b } = await seedRequest();

    const results = await Promise.allSettled([
      service.accept(a, buyerId.toString()),
      service.accept(b, buyerId.toString()),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(Error);

    const statuses = (await proposals.collection.find({ requestId }).toArray()).map(
      (p) => p.status as ProposalStatus,
    );
    expect(statuses.sort()).toEqual([ProposalStatus.ACCEPTED, ProposalStatus.REJECTED]);

    const request = await requests.collection.findOne({ _id: requestId });
    expect(request?.status).toBe(RequestStatus.CLOSED);
    expect(request?.pendingProposalsCount).toBe(0);
    expect(request?.rejectedProposalsCount).toBe(1);
    const winner = await proposals.collection.findOne({ status: ProposalStatus.ACCEPTED });
    expect(request?.executorId?.toString()).toBe(winner?.sellerId.toString());
  });

  it('does not accept on a cancelled or completed request', async () => {
    for (const status of [RequestStatus.CANCELLED, RequestStatus.COMPLETED]) {
      const { requestId, a } = await seedRequest(status);
      await expect(service.accept(a, buyerId.toString())).rejects.toThrow(BadRequestException);
      const request = await requests.collection.findOne({ _id: requestId });
      expect(request?.status).toBe(status);
      const proposal = await proposals.collection.findOne({ _id: new Types.ObjectId(a) });
      expect(proposal?.status).toBe(ProposalStatus.PENDING);
    }
  });

  it('a proposal hidden by moderation cannot be accepted, and nothing changes', async () => {
    const { requestId, a } = await seedRequest();
    await proposals.collection.updateOne(
      { _id: new Types.ObjectId(a) },
      { $set: { hiddenByModeration: true } },
    );

    await expect(service.accept(a, buyerId.toString())).rejects.toThrow(ConflictException);
    const request = await requests.collection.findOne({ _id: requestId });
    expect(request?.status).toBe(RequestStatus.ACTIVE);
    expect(await proposals.collection.countDocuments({ status: ProposalStatus.PENDING })).toBe(2);
  });

  it('completing twice at once counts the deal once', async () => {
    const { a } = await seedRequest();
    await service.accept(a, buyerId.toString());

    const results = await Promise.allSettled([
      service.complete(a, buyerId.toString()),
      service.complete(a, buyerId.toString()),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const buyer = await profiles.collection.findOne({ _id: buyerId });
    const seller = await profiles.collection.findOne({ _id: sellerA });
    expect(buyer?.completedDeals).toBe(1);
    expect(seller?.completedDeals).toBe(1);
  });

  it('cancelling a deal reopens the request; a completed deal cannot be cancelled', async () => {
    const { requestId, a } = await seedRequest();
    await service.accept(a, buyerId.toString());
    await service.cancel(a, buyerId.toString());

    const reopened = await requests.collection.findOne({ _id: requestId });
    expect(reopened?.status).toBe(RequestStatus.ACTIVE);
    expect(reopened?.executorId).toBeUndefined();

    const { a: other } = await seedRequest();
    await service.accept(other, buyerId.toString());
    await service.complete(other, buyerId.toString());
    await expect(service.cancel(other, buyerId.toString())).rejects.toThrow(BadRequestException);
  });

  it('a hidden proposal page is visible only to its author', async () => {
    const { a } = await seedRequest();
    await proposals.collection.updateOne(
      { _id: new Types.ObjectId(a) },
      { $set: { hiddenByModeration: true, moderationReason: 'spam' } },
    );

    await expect(service.getPublic(a)).rejects.toThrow(NotFoundException);
    await expect(service.getPublic(a, sellerB.toString())).rejects.toThrow(NotFoundException);
    const own = (await service.getPublic(a, sellerA.toString())).toObject();
    expect(own).not.toHaveProperty('moderationReason');
    expect(own).not.toHaveProperty('hiddenByModeration');
  });

  it('password accounts do not store googleId, so several can be created', async () => {
    const accounts = connection.model(Account.name, AccountSchema);
    await accounts.syncIndexes();
    await accounts.create({ email: 'one@example.com', password: 'x' });
    await accounts.create({ email: 'two@example.com', password: 'x' });

    const stored = await accounts.collection.find({}).toArray();
    expect(stored).toHaveLength(2);
    expect(stored.every((account) => !('googleId' in account))).toBe(true);
  });
});
