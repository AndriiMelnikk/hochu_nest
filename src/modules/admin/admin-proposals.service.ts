import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { QueryFilter, Model, Types, isValidObjectId } from 'mongoose';
import { Proposal, ProposalDocument, ProposalStatus } from '../../database/schemas/proposal.schema';
import { Request, RequestDocument } from '../../database/schemas/request.schema';
import { Report, ReportDocument, ReportStatus } from '../../database/schemas/report.schema';
import {
  REJECTION_REASON_MIN,
  escapeRegex,
  normalizePaging,
  type ListModerationProposalsDto,
} from './dto/moderation.dto';

type PopulatedSeller = {
  _id: Types.ObjectId;
  name?: string;
  lastName?: string;
  accountId?: { _id: Types.ObjectId; email?: string };
};
type PopulatedRequest = { _id: Types.ObjectId; title?: string };
type ProposalLean = Omit<Proposal, 'sellerId' | 'requestId'> & {
  sellerId?: PopulatedSeller | Types.ObjectId | null;
  requestId?: PopulatedRequest | Types.ObjectId | null;
};

/** Постмодерація пропозицій: пропозиції публікуються одразу, модератор може приховати порушника. */
@Injectable()
export class AdminProposalsService {
  constructor(
    @InjectModel(Proposal.name) private readonly proposals: Model<ProposalDocument>,
    @InjectModel(Request.name) private readonly requests: Model<RequestDocument>,
    @InjectModel(Report.name) private readonly reports: Model<ReportDocument>,
  ) {}

  private readonly populate = [
    {
      path: 'sellerId',
      select: 'name lastName accountId',
      populate: { path: 'accountId', select: 'email' },
    },
    { path: 'requestId', select: 'title' },
  ];

  private format(p: ProposalLean, reportsCount: number, full = false) {
    const seller =
      p.sellerId && 'name' in (p.sellerId as object) ? (p.sellerId as PopulatedSeller) : null;
    const request =
      p.requestId && 'title' in (p.requestId as object) ? (p.requestId as PopulatedRequest) : null;
    return {
      id: p._id.toString(),
      title: p.title,
      price: p.price,
      status: p.status,
      hidden: Boolean(p.hiddenByModeration),
      moderationReason: p.moderationReason ?? null,
      moderatedBy: p.moderatedBy ?? null,
      moderatedAt: p.moderatedAt ?? null,
      createdAt: p.createdAt,
      reportsCount,
      seller: seller
        ? {
            profileId: seller._id.toString(),
            accountId: seller.accountId?._id?.toString() ?? null,
            name: [seller.name, seller.lastName].filter(Boolean).join(' '),
            email: seller.accountId?.email ?? null,
          }
        : null,
      request: request ? { id: request._id.toString(), title: request.title ?? '' } : null,
      ...(full
        ? {
            description: p.description,
            estimatedTime: p.estimatedTime,
            warranty: p.warranty ?? null,
            itemCondition: p.itemCondition ?? null,
            images: p.images ?? [],
            moderationLog: p.moderationLog ?? [],
          }
        : {}),
    };
  }

  private async pendingReportCounts(ids: Types.ObjectId[]) {
    if (ids.length === 0) return new Map<string, number>();
    const grouped = (await this.reports
      .aggregate([
        {
          $match: { targetType: 'proposal', targetId: { $in: ids }, status: ReportStatus.PENDING },
        },
        { $group: { _id: '$targetId', count: { $sum: 1 } } },
      ])
      .exec()) as { _id: Types.ObjectId; count: number }[];
    return new Map(grouped.map((g) => [g._id.toString(), g.count]));
  }

  async list(dto: ListModerationProposalsDto) {
    const { page, pageSize, skip } = normalizePaging(dto);
    const status = dto.status ?? 'visible';
    const query: QueryFilter<ProposalDocument> = {};
    if (status === 'visible') query.hiddenByModeration = { $ne: true };
    if (status === 'hidden') query.hiddenByModeration = true;
    const q = dto.q?.trim();
    if (q) {
      query.$or = [
        { title: { $regex: escapeRegex(q), $options: 'i' } },
        ...(isValidObjectId(q)
          ? [{ _id: new Types.ObjectId(q) }, { requestId: new Types.ObjectId(q) }]
          : []),
      ];
    }

    const [items, count, hiddenCount, totalCount] = await Promise.all([
      this.proposals
        .find(query)
        .populate(this.populate)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean()
        .exec() as unknown as Promise<ProposalLean[]>,
      this.proposals.countDocuments(query).exec(),
      this.proposals.countDocuments({ hiddenByModeration: true }).exec(),
      this.proposals.estimatedDocumentCount().exec(),
    ]);
    const reportCounts = await this.pendingReportCounts(items.map((i) => i._id));

    return {
      count,
      page,
      pageSize,
      counts: { visible: Math.max(0, totalCount - hiddenCount), hidden: hiddenCount },
      results: items.map((p) => this.format(p, reportCounts.get(p._id.toString()) ?? 0)),
    };
  }

  async get(id: string) {
    const proposal = (await this.proposals
      .findById(id)
      .populate(this.populate)
      .lean()
      .exec()) as unknown as ProposalLean | null;
    if (!proposal) throw new NotFoundException('proposal_not_found');
    const counts = await this.pendingReportCounts([proposal._id]);
    return this.format(proposal, counts.get(proposal._id.toString()) ?? 0, true);
  }

  /** Приховує пропозицію й прибирає її з лічильників запиту. Атомарно щодо повторного виклику. */
  async hide(id: string, reason: string, by: string) {
    const trimmed = reason?.trim() ?? '';
    if (trimmed.length < REJECTION_REASON_MIN) throw new BadRequestException('reason_required');
    const now = new Date();
    const proposal = await this.proposals
      .findOneAndUpdate(
        { _id: id, hiddenByModeration: { $ne: true } },
        {
          $set: {
            hiddenByModeration: true,
            moderationReason: trimmed,
            moderatedBy: by,
            moderatedAt: now,
          },
          $push: { moderationLog: { action: 'hidden', reason: trimmed, by, at: now } },
        },
        { returnDocument: 'after' },
      )
      .exec();
    if (!proposal) await this.throwStateError(id);
    await this.adjustRequestCounters(proposal!, -1);
    return { success: true };
  }

  async restore(id: string, by: string) {
    const now = new Date();
    const proposal = await this.proposals
      .findOneAndUpdate(
        { _id: id, hiddenByModeration: true },
        {
          $set: { hiddenByModeration: false, moderatedBy: by, moderatedAt: now },
          $unset: { moderationReason: '' },
          $push: { moderationLog: { action: 'restored', by, at: now } },
        },
        { returnDocument: 'after' },
      )
      .exec();
    if (!proposal) await this.throwStateError(id);
    await this.adjustRequestCounters(proposal!, 1);
    return { success: true };
  }

  private async adjustRequestCounters(proposal: ProposalDocument, delta: 1 | -1) {
    if (proposal.status === ProposalStatus.WITHDRAWN) return;
    const inc: Record<string, number> = { proposalsCount: delta };
    if (proposal.status === ProposalStatus.PENDING) inc.pendingProposalsCount = delta;
    await this.requests.updateOne({ _id: proposal.requestId }, { $inc: inc }).exec();
  }

  private async throwStateError(id: string): Promise<never> {
    const exists = await this.proposals.exists({ _id: id }).exec();
    if (!exists) throw new NotFoundException('proposal_not_found');
    throw new ConflictException('proposal_state_changed');
  }
}
