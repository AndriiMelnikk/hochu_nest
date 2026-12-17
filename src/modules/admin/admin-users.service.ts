import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types } from 'mongoose';
import { Account, AccountDocument } from '../../database/schemas/account.schema';
import { Profile, ProfileDocument } from '../../database/schemas/profile.schema';
import { Request, RequestDocument } from '../../database/schemas/request.schema';
import { Proposal, ProposalDocument } from '../../database/schemas/proposal.schema';
import {
  Report,
  ReportDocument,
  ReportStatus,
  ReportTargetType,
} from '../../database/schemas/report.schema';
import {
  escapeRegex,
  normalizePaging,
  type BlockDuration,
  type ListModerationUsersDto,
} from './dto/moderation.dto';

const DURATION_MS: Record<Exclude<BlockDuration, 'permanent'>, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

interface ProfileLean {
  _id: Types.ObjectId;
  accountId: Types.ObjectId;
  type: string;
  name?: string;
  lastName?: string;
  avatar?: string;
  rating?: number;
  completedDeals?: number;
  isBlocked?: boolean;
  blockedUntil?: Date | null;
  blockReason?: string | null;
  blockedAt?: Date | null;
  blockedBy?: string | null;
}

interface AccountRow {
  _id: Types.ObjectId;
  email: string;
  createdAt: Date;
  profiles: ProfileLean[];
}

/** Профіль заблоковано зараз: прапорець стоїть і строк не минув (null — безстроково). */
export function isProfileBlocked(p: ProfileLean, now = new Date()): boolean {
  return Boolean(p.isBlocked) && (!p.blockedUntil || p.blockedUntil > now);
}

@Injectable()
export class AdminUsersService {
  constructor(
    @InjectModel(Account.name) private readonly accounts: Model<AccountDocument>,
    @InjectModel(Profile.name) private readonly profiles: Model<ProfileDocument>,
    @InjectModel(Request.name) private readonly requests: Model<RequestDocument>,
    @InjectModel(Proposal.name) private readonly proposals: Model<ProposalDocument>,
    @InjectModel(Report.name) private readonly reports: Model<ReportDocument>,
  ) {}

  /**
   * Відкриті скарги в розрізі акаунтів: на самого користувача, на його запити (як покупця)
   * і на його пропозиції (як продавця).
   */
  async pendingReportsByAccount(): Promise<Map<string, number>> {
    const pending = await this.reports
      .find({ status: ReportStatus.PENDING })
      .select('targetType targetId')
      .limit(5000)
      .lean()
      .exec();
    const byType = (type: ReportTargetType) =>
      pending.filter((r) => r.targetType === type).map((r) => r.targetId);

    const [reqs, props] = await Promise.all([
      this.requests
        .find({ _id: { $in: byType(ReportTargetType.REQUEST) } })
        .select('buyerId')
        .lean()
        .exec(),
      this.proposals
        .find({ _id: { $in: byType(ReportTargetType.PROPOSAL) } })
        .select('sellerId')
        .lean()
        .exec(),
    ]);
    const profileOf = new Map<string, string>();
    for (const r of reqs) profileOf.set(r._id.toString(), r.buyerId.toString());
    for (const p of props) profileOf.set(p._id.toString(), p.sellerId.toString());

    const profileIds = Array.from(new Set(profileOf.values())).map((id) => new Types.ObjectId(id));
    const profileDocs = await this.profiles
      .find({ _id: { $in: profileIds } })
      .select('accountId')
      .lean()
      .exec();
    const accountOfProfile = new Map(
      profileDocs.map((p) => [p._id.toString(), p.accountId.toString()]),
    );

    const counts = new Map<string, number>();
    for (const report of pending) {
      const target = report.targetId.toString();
      const accountId =
        report.targetType === ReportTargetType.USER
          ? target
          : accountOfProfile.get(profileOf.get(target) ?? '');
      if (accountId) counts.set(accountId, (counts.get(accountId) ?? 0) + 1);
    }
    return counts;
  }

  private formatProfile(p: ProfileLean, now: Date) {
    return {
      id: p._id.toString(),
      type: p.type,
      name: [p.name, p.lastName].filter(Boolean).join(' '),
      avatar: p.avatar ?? null,
      rating: p.rating ?? 0,
      completedDeals: p.completedDeals ?? 0,
      blocked: isProfileBlocked(p, now),
      blockedUntil: p.blockedUntil ?? null,
      blockReason: p.blockReason ?? null,
      blockedAt: p.blockedAt ?? null,
      blockedBy: p.blockedBy ?? null,
    };
  }

  private formatAccount(row: AccountRow, reports: number, now = new Date()) {
    const profiles = row.profiles.map((p) => this.formatProfile(p, now));
    const blockedProfile = profiles.find((p) => p.blocked);
    return {
      id: row._id.toString(),
      email: row.email,
      name: profiles.find((p) => p.name)?.name ?? '',
      createdAt: row.createdAt,
      status: blockedProfile ? ('blocked' as const) : ('active' as const),
      blockedUntil: blockedProfile?.blockedUntil ?? null,
      blockReason: blockedProfile?.blockReason ?? null,
      reports,
      profiles,
    };
  }

  async list(dto: ListModerationUsersDto) {
    const { page, pageSize, skip } = normalizePaging(dto);
    const filter = dto.filter ?? 'all';
    const now = new Date();
    const reportCounts = await this.pendingReportsByAccount();

    const pipeline: PipelineStage[] = [
      {
        $lookup: {
          from: this.profiles.collection.name,
          localField: '_id',
          foreignField: 'accountId',
          as: 'profiles',
        },
      },
    ];
    const q = dto.q?.trim();
    if (q) {
      const rx = { $regex: escapeRegex(q), $options: 'i' };
      const or: Record<string, unknown>[] = [
        { email: rx },
        { 'profiles.name': rx },
        { 'profiles.lastName': rx },
      ];
      if (Types.ObjectId.isValid(q)) or.push({ _id: new Types.ObjectId(q) });
      pipeline.push({ $match: { $or: or } });
    }
    if (filter === 'blocked') {
      pipeline.push({
        $match: {
          profiles: {
            $elemMatch: {
              isBlocked: true,
              $or: [{ blockedUntil: null }, { blockedUntil: { $gt: now } }],
            },
          },
        },
      });
    }
    if (filter === 'reported') {
      pipeline.push({
        $match: {
          _id: { $in: Array.from(reportCounts.keys()).map((id) => new Types.ObjectId(id)) },
        },
      });
    }
    pipeline.push(
      { $sort: { createdAt: -1 } },
      {
        $facet: {
          results: [
            { $skip: skip },
            { $limit: pageSize },
            { $project: { email: 1, createdAt: 1, profiles: 1 } },
          ],
          total: [{ $count: 'count' }],
        },
      },
    );

    const [facet] = (await this.accounts.aggregate(pipeline).exec()) as {
      results: AccountRow[];
      total: { count: number }[];
    }[];
    const [blockedCount] = await Promise.all([
      this.profiles
        .distinct('accountId', {
          isBlocked: true,
          $or: [{ blockedUntil: null }, { blockedUntil: { $gt: now } }],
        })
        .exec(),
    ]);

    return {
      count: facet?.total[0]?.count ?? 0,
      page,
      pageSize,
      counts: { reported: reportCounts.size, blocked: blockedCount.length },
      results: (facet?.results ?? []).map((row) =>
        this.formatAccount(row, reportCounts.get(row._id.toString()) ?? 0, now),
      ),
    };
  }

  async get(accountId: string) {
    const account = await this.accounts.findById(accountId).select('email createdAt').lean().exec();
    if (!account) throw new NotFoundException('user_not_found');
    const profiles = (await this.profiles
      .find({ accountId: account._id })
      .lean()
      .exec()) as unknown as ProfileLean[];
    const profileIds = profiles.map((p) => p._id);

    const [reportCounts, requestsCount, proposalsCount, recentRequests, recentProposals] =
      await Promise.all([
        this.pendingReportsByAccount(),
        this.requests.countDocuments({ buyerId: { $in: profileIds } }).exec(),
        this.proposals.countDocuments({ sellerId: { $in: profileIds } }).exec(),
        this.requests
          .find({ buyerId: { $in: profileIds } })
          .select('title status createdAt')
          .sort({ createdAt: -1 })
          .limit(5)
          .lean()
          .exec(),
        this.proposals
          .find({ sellerId: { $in: profileIds } })
          .select('title price status hiddenByModeration requestId createdAt')
          .sort({ createdAt: -1 })
          .limit(5)
          .lean()
          .exec(),
      ]);

    return {
      ...this.formatAccount(
        { ...(account as unknown as AccountRow), profiles },
        reportCounts.get(account._id.toString()) ?? 0,
      ),
      stats: { requests: requestsCount, proposals: proposalsCount },
      recentRequests: recentRequests.map((r) => ({
        id: r._id.toString(),
        title: r.title,
        status: r.status,
        createdAt: (r as unknown as { createdAt: Date }).createdAt,
      })),
      recentProposals: recentProposals.map((p) => ({
        id: p._id.toString(),
        title: p.title,
        price: p.price,
        status: p.status,
        hidden: Boolean(p.hiddenByModeration),
        requestId: p.requestId.toString(),
        createdAt: (p as unknown as { createdAt: Date }).createdAt,
      })),
    };
  }

  /** Блокує всі профілі акаунта; JwtStrategy перевіряє блокування на кожному запиті. */
  async block(accountId: string, duration: BlockDuration, reason: string, by: string) {
    await this.assertAccount(accountId);
    const now = new Date();
    const blockedUntil =
      duration === 'permanent' ? null : new Date(now.getTime() + DURATION_MS[duration]);
    await this.profiles
      .updateMany(
        { accountId: new Types.ObjectId(accountId) },
        {
          $set: {
            isBlocked: true,
            blockedUntil,
            blockReason: reason.trim(),
            blockedAt: now,
            blockedBy: by,
          },
        },
      )
      .exec();
    return { success: true, blockedUntil };
  }

  async unblock(accountId: string) {
    await this.assertAccount(accountId);
    await this.profiles
      .updateMany(
        { accountId: new Types.ObjectId(accountId) },
        { $set: { isBlocked: false, blockedUntil: null, blockReason: null } },
      )
      .exec();
    return { success: true };
  }

  private async assertAccount(accountId: string) {
    const exists = await this.accounts.exists({ _id: accountId }).exec();
    if (!exists) throw new NotFoundException('user_not_found');
  }
}
