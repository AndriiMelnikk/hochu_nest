import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { QueryFilter, Model, Types } from 'mongoose';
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
import { normalizePaging, type ListReportsDto } from './dto/moderation.dto';

interface ReportLean {
  _id: Types.ObjectId;
  reporterId: Types.ObjectId;
  targetType: string;
  targetId: Types.ObjectId;
  reason: string;
  details?: string | null;
  status: ReportStatus;
  resolvedBy?: string | null;
  resolvedAt?: Date | null;
  resolutionNote?: string | null;
  createdAt: Date;
}

export interface ReportTarget {
  type: string;
  id: string;
  title: string;
  status: string | null;
  hidden: boolean;
  /** Для запиту — id запиту; для пропозиції — id запиту, до якого вона належить. */
  requestId: string | null;
  owner: { accountId: string; name: string; email: string | null } | null;
  exists: boolean;
}

@Injectable()
export class AdminReportsService {
  constructor(
    @InjectModel(Report.name) private readonly reports: Model<ReportDocument>,
    @InjectModel(Account.name) private readonly accounts: Model<AccountDocument>,
    @InjectModel(Profile.name) private readonly profiles: Model<ProfileDocument>,
    @InjectModel(Request.name) private readonly requests: Model<RequestDocument>,
    @InjectModel(Proposal.name) private readonly proposals: Model<ProposalDocument>,
  ) {}

  async list(dto: ListReportsDto) {
    const { page, pageSize, skip } = normalizePaging(dto);
    const status = dto.status ?? 'pending';
    const query: QueryFilter<ReportDocument> = {};
    if (status === 'resolved')
      query.status = { $in: [ReportStatus.RESOLVED, ReportStatus.REVIEWED] };
    else if (status !== 'all') query.status = status as ReportStatus;
    if (dto.targetType && dto.targetType !== 'all')
      query.targetType = dto.targetType as ReportTargetType;

    const [items, count, grouped] = await Promise.all([
      this.reports
        .find(query)
        .sort({ createdAt: status === 'pending' ? 1 : -1 })
        .skip(skip)
        .limit(pageSize)
        .lean()
        .exec() as unknown as Promise<ReportLean[]>,
      this.reports.countDocuments(query).exec(),
      this.reports
        .aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }])
        .exec() as Promise<{ _id: ReportStatus; count: number }[]>,
    ]);

    const counts = { pending: 0, resolved: 0, rejected: 0 };
    for (const g of grouped) {
      if (g._id === ReportStatus.PENDING) counts.pending += g.count;
      else if (g._id === ReportStatus.REJECTED) counts.rejected += g.count;
      else counts.resolved += g.count;
    }

    const [targets, reporters] = await Promise.all([
      this.loadTargets(items),
      this.accounts
        .find({ _id: { $in: items.map((r) => r.reporterId) } })
        .select('email')
        .lean()
        .exec(),
    ]);
    const reporterEmail = new Map(reporters.map((a) => [a._id.toString(), a.email]));

    return {
      count,
      page,
      pageSize,
      counts,
      results: items.map((r) => ({
        id: r._id.toString(),
        reason: r.reason,
        details: r.details ?? null,
        status: r.status === ReportStatus.REVIEWED ? ReportStatus.RESOLVED : r.status,
        createdAt: r.createdAt,
        resolvedBy: r.resolvedBy ?? null,
        resolvedAt: r.resolvedAt ?? null,
        resolutionNote: r.resolutionNote ?? null,
        reporter: {
          accountId: r.reporterId.toString(),
          email: reporterEmail.get(r.reporterId.toString()) ?? null,
        },
        target: targets.get(`${r.targetType}:${r.targetId.toString()}`) ?? {
          type: r.targetType,
          id: r.targetId.toString(),
          title: '',
          status: null,
          hidden: false,
          requestId: null,
          owner: null,
          exists: false,
        },
      })),
    };
  }

  /** Підвантажує об'єкти скарг і їхніх власників пакетно (без N+1). */
  private async loadTargets(items: ReportLean[]): Promise<Map<string, ReportTarget>> {
    const ids = (type: string) => items.filter((r) => r.targetType === type).map((r) => r.targetId);

    const [reqs, props, users] = await Promise.all([
      this.requests
        .find({ _id: { $in: ids('request') } })
        .select('title status buyerId')
        .lean()
        .exec(),
      this.proposals
        .find({ _id: { $in: ids('proposal') } })
        .select('title status hiddenByModeration sellerId requestId')
        .lean()
        .exec(),
      this.accounts
        .find({ _id: { $in: ids('user') } })
        .select('email')
        .lean()
        .exec(),
    ]);

    const profileIds = [...reqs.map((r) => r.buyerId), ...props.map((p) => p.sellerId)];
    const profileDocs = await this.profiles
      .find({ _id: { $in: profileIds } })
      .select('accountId name lastName')
      .populate({ path: 'accountId', select: 'email' })
      .lean()
      .exec();
    const owners = new Map(
      profileDocs.map((p) => {
        const account = p.accountId as unknown as { _id: Types.ObjectId; email?: string } | null;
        return [
          p._id.toString(),
          {
            accountId: account?._id?.toString() ?? '',
            name: [p.name, p.lastName].filter(Boolean).join(' '),
            email: account?.email ?? null,
          },
        ];
      }),
    );

    const map = new Map<string, ReportTarget>();
    for (const r of reqs) {
      map.set(`request:${r._id.toString()}`, {
        type: 'request',
        id: r._id.toString(),
        title: r.title,
        status: r.status,
        hidden: false,
        requestId: r._id.toString(),
        owner: owners.get(r.buyerId.toString()) ?? null,
        exists: true,
      });
    }
    for (const p of props) {
      map.set(`proposal:${p._id.toString()}`, {
        type: 'proposal',
        id: p._id.toString(),
        title: p.title,
        status: p.status,
        hidden: Boolean(p.hiddenByModeration),
        requestId: p.requestId.toString(),
        owner: owners.get(p.sellerId.toString()) ?? null,
        exists: true,
      });
    }
    for (const a of users) {
      map.set(`user:${a._id.toString()}`, {
        type: 'user',
        id: a._id.toString(),
        title: a.email,
        status: null,
        hidden: false,
        requestId: null,
        owner: { accountId: a._id.toString(), name: '', email: a.email },
        exists: true,
      });
    }
    return map;
  }

  async resolve(id: string, status: 'resolved' | 'rejected', note: string | undefined, by: string) {
    const res = await this.reports
      .updateOne(
        { _id: id },
        {
          $set: {
            status: status === 'resolved' ? ReportStatus.RESOLVED : ReportStatus.REJECTED,
            resolvedBy: by,
            resolvedAt: new Date(),
            resolutionNote: note?.trim() || null,
          },
        },
      )
      .exec();
    if (res.matchedCount === 0) throw new NotFoundException('report_not_found');
    return { success: true };
  }

  async reopen(id: string) {
    const res = await this.reports
      .updateOne(
        { _id: id },
        { $set: { status: ReportStatus.PENDING, resolvedBy: null, resolvedAt: null } },
      )
      .exec();
    if (res.matchedCount === 0) throw new NotFoundException('report_not_found');
    return { success: true };
  }
}
