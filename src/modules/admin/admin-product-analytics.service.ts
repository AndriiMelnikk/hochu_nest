import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage, Types } from 'mongoose';
import { Account, AccountDocument } from '../../database/schemas/account.schema';
import { Profile, ProfileDocument } from '../../database/schemas/profile.schema';
import { Request, RequestDocument, RequestStatus } from '../../database/schemas/request.schema';
import { Proposal, ProposalDocument } from '../../database/schemas/proposal.schema';
import { Category, CategoryDocument } from '../../database/schemas/category.schema';

export type ProductRange = '7d' | '30d' | '90d';

const RANGE_DAYS: Record<ProductRange, number> = { '7d': 7, '30d': 30, '90d': 90 };
const TIME_ZONE = 'Europe/Kyiv';
const TOP_CATEGORIES = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ProductCounter {
  /** За вибраний період. */
  current: number;
  /** За такий самий попередній період — для порівняння. */
  previous: number;
}

export interface ProductAnalytics {
  range: ProductRange;
  totals: {
    users: number;
    buyers: number;
    sellers: number;
    activeRequests: number;
    activeWithoutProposals: number;
    proposals: number;
  };
  period: {
    users: ProductCounter;
    requests: ProductCounter;
    proposals: ProductCounter;
  };
  series: { date: string; users: number; requests: number; proposals: number }[];
  categories: { id: string | null; title: { uk: string; en: string } | null; count: number }[];
  generatedAt: string;
}

type DailyRow = { _id: string; count: number };

/** Продуктові показники платформи з MongoDB для «Аналітика → Продукт». */
@Injectable()
export class AdminProductAnalyticsService {
  constructor(
    @InjectModel(Account.name) private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Profile.name) private readonly profileModel: Model<ProfileDocument>,
    @InjectModel(Request.name) private readonly requestModel: Model<RequestDocument>,
    @InjectModel(Proposal.name) private readonly proposalModel: Model<ProposalDocument>,
    @InjectModel(Category.name) private readonly categoryModel: Model<CategoryDocument>,
  ) {}

  async get(range: ProductRange, now = new Date()): Promise<ProductAnalytics> {
    const days = RANGE_DAYS[range];
    const dates = this.dayKeys(now, days);
    // Північ першого дня періоду за київським часом.
    const from = this.kyivMidnight(dates[0]);
    const prevFrom = new Date(from.getTime() - days * DAY_MS);
    const inRange = { createdAt: { $gte: from } };
    const inPrev = { createdAt: { $gte: prevFrom, $lt: from } };

    const [
      users,
      profilesByType,
      activeRequests,
      activeWithoutProposals,
      proposals,
      usersNow,
      usersPrev,
      requestsNow,
      requestsPrev,
      proposalsNow,
      proposalsPrev,
      usersDaily,
      requestsDaily,
      proposalsDaily,
      byCategory,
    ] = await Promise.all([
      this.accountModel.countDocuments().exec(),
      this.profileModel
        .aggregate<{
          _id: string;
          count: number;
        }>([{ $group: { _id: '$type', count: { $sum: 1 } } }])
        .exec(),
      this.requestModel.countDocuments({ status: RequestStatus.ACTIVE }).exec(),
      this.requestModel
        .countDocuments({ status: RequestStatus.ACTIVE, proposalsCount: { $lte: 0 } })
        .exec(),
      this.proposalModel.countDocuments().exec(),
      this.accountModel.countDocuments(inRange).exec(),
      this.accountModel.countDocuments(inPrev).exec(),
      this.requestModel.countDocuments(inRange).exec(),
      this.requestModel.countDocuments(inPrev).exec(),
      this.proposalModel.countDocuments(inRange).exec(),
      this.proposalModel.countDocuments(inPrev).exec(),
      this.accountModel.aggregate<DailyRow>(this.dailyPipeline(from)).exec(),
      this.requestModel.aggregate<DailyRow>(this.dailyPipeline(from)).exec(),
      this.proposalModel.aggregate<DailyRow>(this.dailyPipeline(from)).exec(),
      this.requestModel
        .aggregate<{
          _id: Types.ObjectId | null;
          count: number;
        }>([
          { $match: inRange },
          { $group: { _id: '$category', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
        ])
        .exec(),
    ]);

    const toMap = (rows: DailyRow[]) => new Map(rows.map((r) => [r._id, r.count]));
    const [u, r, p] = [toMap(usersDaily), toMap(requestsDaily), toMap(proposalsDaily)];

    return {
      range,
      totals: {
        users,
        buyers: profilesByType.find((x) => x._id === 'buyer')?.count ?? 0,
        sellers: profilesByType.find((x) => x._id === 'seller')?.count ?? 0,
        activeRequests,
        activeWithoutProposals,
        proposals,
      },
      period: {
        users: { current: usersNow, previous: usersPrev },
        requests: { current: requestsNow, previous: requestsPrev },
        proposals: { current: proposalsNow, previous: proposalsPrev },
      },
      series: dates.map((date) => ({
        date,
        users: u.get(date) ?? 0,
        requests: r.get(date) ?? 0,
        proposals: p.get(date) ?? 0,
      })),
      categories: await this.namedCategories(byCategory),
      generatedAt: now.toISOString(),
    };
  }

  /** Кількість документів по днях (YYYY-MM-DD за київським часом). */
  private dailyPipeline(from: Date): PipelineStage[] {
    return [
      { $match: { createdAt: { $gte: from } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TIME_ZONE } },
          count: { $sum: 1 },
        },
      },
    ];
  }

  /** Останні `days` днів, включно з сьогодні, за київським часом. */
  private dayKeys(now: Date, days: number): string[] {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE });
    return Array.from({ length: days }, (_, i) =>
      fmt.format(new Date(now.getTime() - (days - 1 - i) * DAY_MS)),
    );
  }

  private kyivMidnight(day: string): Date {
    const utc = new Date(`${day}T00:00:00Z`);
    const offset =
      new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, timeZoneName: 'shortOffset' })
        .formatToParts(utc)
        .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
    const [, sign, hours, minutes] = /GMT([+-])?(\d+)?(?::(\d+))?/.exec(offset) ?? [];
    const total = (Number(hours) || 0) * 60 + (Number(minutes) || 0);
    return new Date(utc.getTime() - (sign === '-' ? -total : total) * 60_000);
  }

  private async namedCategories(rows: { _id: Types.ObjectId | null; count: number }[]) {
    const top = rows.slice(0, TOP_CATEGORIES);
    const rest = rows.slice(TOP_CATEGORIES).reduce((sum, row) => sum + row.count, 0);
    const ids = top.map((row) => row._id).filter((id): id is Types.ObjectId => !!id);
    const found = await this.categoryModel
      .find({ _id: { $in: ids } }, { 'translations.uk.title': 1, 'translations.en.title': 1 })
      .lean()
      .exec();
    const titles = new Map(
      found.map((c) => [
        String(c._id),
        { uk: c.translations?.uk?.title ?? '', en: c.translations?.en?.title ?? '' },
      ]),
    );

    const result: ProductAnalytics['categories'] = top.map((row) => ({
      id: row._id ? String(row._id) : null,
      title: row._id ? (titles.get(String(row._id)) ?? null) : null,
      count: row.count,
    }));
    // «Інші» — решта категорій одним рядком; title: null + id: 'other' розрізняє фронтенд.
    if (rest > 0) result.push({ id: 'other', title: null, count: rest });
    return result;
  }
}
