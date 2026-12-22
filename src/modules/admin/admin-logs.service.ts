import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type QueryFilter, Model, type PipelineStage, Types } from 'mongoose';
import { RequestLog, RequestLogDocument } from '../../database/schemas/request-log.schema';
import { ErrorLog, ErrorLogDocument } from '../../database/schemas/error-log.schema';
import { SecurityEvent, SecurityEventDocument } from '../../database/schemas/security-event.schema';
import { Account, AccountDocument } from '../../database/schemas/account.schema';
import { Profile, ProfileDocument } from '../../database/schemas/profile.schema';
import { isLoopback } from '../logs/log-utils';
import {
  ERROR_LOG_TTL_DAYS,
  REQUEST_LOG_TTL_DAYS,
  SECURITY_EVENT_TTL_DAYS,
} from '../logs/logs.constants';
import type {
  ActorLogsDto,
  ErrorOccurrencesDto,
  ListErrorGroupsDto,
  ListRequestLogsDto,
  ListSecurityEventsDto,
  LogRange,
} from './dto/logs.dto';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Тривалість періоду і крок графіка (≈12–30 точок). */
const RANGES: Record<LogRange, { ms: number; step: number }> = {
  '1h': { ms: HOUR, step: 5 * MIN },
  '24h': { ms: DAY, step: HOUR },
  '7d': { ms: 7 * DAY, step: 6 * HOUR },
  '14d': { ms: 14 * DAY, step: 12 * HOUR },
  '30d': { ms: 30 * DAY, step: DAY },
  '90d': { ms: 90 * DAY, step: 3 * DAY },
};

/** Пороги, з яких IP позначається як підозрілий. */
const SUSPICION = {
  requestsPerHour: 300,
  scanner4xx: 20,
  scannerShare: 0.5,
  failedLogins: 5,
  accountsPerIp: 3,
};

export type IpFlag =
  | 'server'
  | 'heavy'
  | 'scanner'
  | 'rate_limited'
  | 'brute_force'
  | 'many_accounts'
  | 'bot'
  | 'tool';

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sumIf = (cond: unknown) => ({ $sum: { $cond: [cond, 1, 0] } });
const is5xx = { $gte: ['$status', 500] };
const is4xx = { $and: [{ $gte: ['$status', 400] }, { $lt: ['$status', 500] }] };
const is429 = { $eq: ['$status', 429] };

/** `$percentile` (MongoDB 7+) ще немає в типах Mongoose. */
const P95_DURATION = {
  $percentile: { input: '$durationMs', p: [0.95], method: 'approximate' },
} as never;

interface StatusCounts {
  requests: number;
  errors4xx: number;
  errors5xx: number;
  rateLimited: number;
}
interface SeriesRow {
  _id: number;
  requests: number;
  errors: number;
  warnings: number;
}
interface CountRow<K> {
  _id: K;
  count: number;
}
interface OverviewTotals extends StatusCounts {
  avgMs: number;
  p95?: number[];
  ips: string[];
  accounts: (Types.ObjectId | null)[];
}
interface IpRow extends StatusCounts {
  _id: string;
  accounts: (Types.ObjectId | null)[];
  kinds: string[];
  firstSeen: Date;
  lastSeen: Date;
  browser?: string;
  os?: string;
}
interface AccountRow {
  _id: Types.ObjectId;
  requests: number;
  errors4xx: number;
  errors5xx: number;
  ips: string[];
  lastSeen: Date;
}
interface RouteRow {
  _id: { method: string; route: string };
  count: number;
  avgMs: number;
  maxMs: number;
  errors4xx: number;
  errors5xx: number;
}
interface ErrorPageRow {
  _id: string;
  errors: number;
  errors5xx: number;
}
interface OverviewFacet {
  totals: OverviewTotals[];
  series: SeriesRow[];
  ips: IpRow[];
  accounts: AccountRow[];
  routes: RouteRow[];
  statuses: CountRow<number>[];
  kinds: CountRow<string>[];
  errorPages: ErrorPageRow[];
}
interface ErrorGroupRow {
  _id: string;
  count: number;
  lastSeen: Date;
  firstSeen: Date;
  message: string;
  name?: string;
  source: string;
  level: string;
  context?: string;
  status?: number;
  code?: string;
  method?: string;
  route?: string;
  stack?: string;
  pages: (string | null)[];
  accounts: unknown[];
  ips: unknown[];
  series: number[];
}
interface ActorTotals extends StatusCounts {
  avgMs: number;
  firstSeen: Date;
  lastSeen: Date;
}
interface ActorFacet {
  totals: ActorTotals[];
  series: SeriesRow[];
  routes: {
    _id: { method: string; route: string };
    count: number;
    errors: number;
    avgMs: number;
  }[];
  statuses: CountRow<number>[];
  agents: {
    _id: string | null;
    count: number;
    browser?: string;
    os?: string;
    device?: string;
    kind: string;
    lastSeen: Date;
  }[];
  related: { _id: Types.ObjectId | string; count: number; lastSeen: Date }[];
  pages: CountRow<string>[];
}
interface ActorErrorRow {
  _id: string;
  count: number;
  lastSeen: Date;
  message: string;
  source: string;
  route?: string;
  page?: string;
}

interface Window {
  from: Date;
  step: number;
  points: number;
}

/** Звіти для розділу «Логи» адмінки. Дані — з колекцій, які пише LogsModule. */
@Injectable()
export class AdminLogsService {
  constructor(
    @InjectModel(RequestLog.name) private readonly requests: Model<RequestLogDocument>,
    @InjectModel(ErrorLog.name) private readonly errors: Model<ErrorLogDocument>,
    @InjectModel(SecurityEvent.name) private readonly security: Model<SecurityEventDocument>,
    @InjectModel(Account.name) private readonly accounts: Model<AccountDocument>,
    @InjectModel(Profile.name) private readonly profiles: Model<ProfileDocument>,
  ) {}

  /** Початок періоду, вирівняний на крок, щоб остання точка графіка містила «зараз». */
  private window(range: LogRange, now = Date.now()): Window {
    const { ms, step } = RANGES[range];
    const points = Math.round(ms / step);
    const from = new Date(Math.floor(now / step) * step - (points - 1) * step);
    return { from, step, points };
  }

  private bucket(w: Window) {
    return { $floor: { $divide: [{ $subtract: ['$ts', w.from] }, w.step] } };
  }

  private fill<T extends object>(w: Window, rows: (T & { _id: number })[], empty: T) {
    const byIndex = new Map(rows.map(({ _id, ...rest }) => [_id, rest]));
    return Array.from({ length: w.points }, (_, i) => ({
      ts: new Date(w.from.getTime() + i * w.step).toISOString(),
      ...empty,
      ...(byIndex.get(i) ?? {}),
    }));
  }

  private async emails(ids: (Types.ObjectId | string | undefined | null)[]) {
    const unique = [...new Set(ids.filter(Boolean).map(String))];
    if (!unique.length) return new Map<string, string>();
    const docs = await this.accounts
      .find({ _id: { $in: unique } })
      .select('email')
      .lean<{ _id: Types.ObjectId; email: string }[]>();
    return new Map(docs.map((d) => [d._id.toString(), d.email]));
  }

  async overview(range: LogRange = '24h') {
    const w = this.window(range);
    const since = { ts: { $gte: w.from } };
    const hours = RANGES[range].ms / HOUR;

    const [[facet], securityByType, failedLoginsByIp, errorGroups, errorsBySource] =
      await Promise.all([
        this.requests.aggregate<OverviewFacet>([
          { $match: since },
          {
            $facet: {
              totals: [
                {
                  $group: {
                    _id: null,
                    requests: { $sum: 1 },
                    errors5xx: sumIf(is5xx),
                    errors4xx: sumIf(is4xx),
                    rateLimited: sumIf(is429),
                    avgMs: { $avg: '$durationMs' },
                    p95: P95_DURATION,
                    ips: { $addToSet: '$ip' },
                    accounts: { $addToSet: '$accountId' },
                  },
                },
              ],
              series: [
                {
                  $group: {
                    _id: this.bucket(w),
                    requests: { $sum: 1 },
                    errors: sumIf(is5xx),
                    warnings: sumIf(is4xx),
                  },
                },
              ],
              ips: [
                {
                  $group: {
                    _id: '$ip',
                    requests: { $sum: 1 },
                    errors4xx: sumIf(is4xx),
                    errors5xx: sumIf(is5xx),
                    rateLimited: sumIf(is429),
                    accounts: { $addToSet: '$accountId' },
                    kinds: { $addToSet: '$kind' },
                    firstSeen: { $min: '$ts' },
                    lastSeen: { $max: '$ts' },
                    browser: { $last: '$browser' },
                    os: { $last: '$os' },
                  },
                },
                { $sort: { requests: -1 } },
                { $limit: 25 },
              ],
              accounts: [
                { $match: { accountId: { $exists: true } } },
                {
                  $group: {
                    _id: '$accountId',
                    requests: { $sum: 1 },
                    errors4xx: sumIf(is4xx),
                    errors5xx: sumIf(is5xx),
                    ips: { $addToSet: '$ip' },
                    lastSeen: { $max: '$ts' },
                  },
                },
                { $sort: { requests: -1 } },
                { $limit: 20 },
              ],
              routes: [
                {
                  $group: {
                    _id: { method: '$method', route: '$route' },
                    count: { $sum: 1 },
                    avgMs: { $avg: '$durationMs' },
                    maxMs: { $max: '$durationMs' },
                    errors4xx: sumIf(is4xx),
                    errors5xx: sumIf(is5xx),
                  },
                },
                { $sort: { count: -1 } },
                { $limit: 300 },
              ],
              statuses: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
              kinds: [{ $group: { _id: '$kind', count: { $sum: 1 } } }],
              errorPages: [
                { $match: { page: { $exists: true }, status: { $gte: 400 } } },
                {
                  $group: {
                    _id: '$page',
                    errors: { $sum: 1 },
                    errors5xx: sumIf(is5xx),
                  },
                },
                { $sort: { errors5xx: -1, errors: -1 } },
                { $limit: 10 },
              ],
            },
          },
        ]),
        this.security.aggregate<{ _id: string; count: number }>([
          { $match: since },
          { $group: { _id: '$type', count: { $sum: 1 } } },
        ]),
        this.security.aggregate<{ _id: string; count: number }>([
          { $match: { ...since, type: { $in: ['login_failed', 'admin_login_failed'] } } },
          { $group: { _id: '$ip', count: { $sum: 1 } } },
        ]),
        this.errorGroups({ range, limit: 6 }),
        this.errors.aggregate<{ _id: string; count: number }>([
          { $match: since },
          { $group: { _id: '$source', count: { $sum: 1 } } },
        ]),
      ]);

    const totals: Partial<OverviewTotals> = facet.totals[0] ?? {};
    const failedByIp = new Map(failedLoginsByIp.map((r) => [r._id, r.count]));
    const securityCounts = Object.fromEntries(securityByType.map((r) => [r._id, r.count]));

    const ipRows = facet.ips;
    const accountRows = facet.accounts;
    const emails = await this.emails([
      ...accountRows.map((r) => r._id),
      ...ipRows.flatMap((r) => (r.accounts as Types.ObjectId[]).slice(0, 3)),
    ]);

    const routes = facet.routes.map((r) => ({
      method: r._id.method,
      route: r._id.route,
      count: r.count,
      avgMs: Math.round(r.avgMs),
      maxMs: r.maxMs,
      errors4xx: r.errors4xx,
      errors5xx: r.errors5xx,
    }));

    return {
      range,
      from: w.from.toISOString(),
      retentionDays: {
        requests: REQUEST_LOG_TTL_DAYS,
        errors: ERROR_LOG_TTL_DAYS,
        security: SECURITY_EVENT_TTL_DAYS,
      },
      totals: {
        requests: totals.requests ?? 0,
        errors5xx: totals.errors5xx ?? 0,
        errors4xx: totals.errors4xx ?? 0,
        rateLimited: totals.rateLimited ?? 0,
        avgMs: Math.round(totals.avgMs ?? 0),
        p95Ms: Math.round(totals.p95?.[0] ?? 0),
        uniqueIps: totals.ips?.length ?? 0,
        uniqueAccounts: (totals.accounts as unknown[] | undefined)?.filter(Boolean).length ?? 0,
        failedLogins: (securityCounts.login_failed ?? 0) + (securityCounts.admin_login_failed ?? 0),
        appErrors: errorsBySource.reduce((sum, r) => sum + r.count, 0),
      },
      series: this.fill(w, facet.series, { requests: 0, errors: 0, warnings: 0 }),
      topIps: ipRows.map((r) => {
        const accounts = (r.accounts as Types.ObjectId[]).filter(Boolean);
        const failedLogins = failedByIp.get(r._id) ?? 0;
        return {
          ip: r._id,
          requests: r.requests,
          errors4xx: r.errors4xx,
          errors5xx: r.errors5xx,
          rateLimited: r.rateLimited,
          failedLogins,
          accountsCount: accounts.length,
          accounts: accounts
            .slice(0, 3)
            .map((id) => ({ id: id.toString(), email: emails.get(id.toString()) ?? null })),
          firstSeen: r.firstSeen,
          lastSeen: r.lastSeen,
          browser: (r.browser as string) ?? null,
          os: (r.os as string) ?? null,
          flags: this.ipFlags(r, accounts.length, failedLogins, hours),
        };
      }),
      topAccounts: accountRows.map((r) => ({
        accountId: r._id.toString(),
        email: emails.get(r._id.toString()) ?? null,
        requests: r.requests,
        errors4xx: r.errors4xx,
        errors5xx: r.errors5xx,
        ipsCount: r.ips.length,
        lastSeen: r.lastSeen,
      })),
      topRoutes: routes.slice(0, 15),
      slowRoutes: routes
        .filter((r) => r.count >= 3)
        .sort((a, b) => b.avgMs - a.avgMs)
        .slice(0, 10),
      failingRoutes: routes
        .filter((r) => r.errors5xx > 0)
        .sort((a, b) => b.errors5xx - a.errors5xx)
        .slice(0, 10),
      statuses: facet.statuses
        .map((r) => ({ status: r._id, count: r.count }))
        .sort((a, b) => a.status - b.status),
      kinds: Object.fromEntries(facet.kinds.map((r) => [r._id, r.count])),
      errorPages: facet.errorPages.map((r) => ({
        page: r._id,
        errors: r.errors,
        errors5xx: r.errors5xx,
      })),
      security: securityCounts,
      topErrors: errorGroups.groups,
    };
  }

  private ipFlags(
    row: { _id: string; requests: number; errors4xx: number; rateLimited: number; kinds: string[] },
    accounts: number,
    failedLogins: number,
    hours: number,
  ): IpFlag[] {
    if (isLoopback(row._id) || row.kinds.includes('server')) return ['server'];
    const flags: IpFlag[] = [];
    if (row.requests / hours > SUSPICION.requestsPerHour) flags.push('heavy');
    if (
      row.errors4xx >= SUSPICION.scanner4xx &&
      row.errors4xx / row.requests >= SUSPICION.scannerShare
    ) {
      flags.push('scanner');
    }
    if (row.rateLimited > 0) flags.push('rate_limited');
    if (failedLogins >= SUSPICION.failedLogins) flags.push('brute_force');
    if (accounts >= SUSPICION.accountsPerIp) flags.push('many_accounts');
    if (row.kinds.includes('bot')) flags.push('bot');
    if (row.kinds.includes('tool')) flags.push('tool');
    return flags;
  }

  async listRequests(dto: ListRequestLogsDto) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 50;
    const filter: QueryFilter<RequestLog> = { ts: { $gte: this.window(dto.range ?? '24h').from } };
    if (dto.ip) filter.ip = dto.ip;
    if (dto.accountId) filter.accountId = new Types.ObjectId(dto.accountId);
    if (dto.method) filter.method = dto.method;
    if (dto.kind) filter.kind = dto.kind as RequestLog['kind'];
    if (dto.minMs) filter.durationMs = { $gte: dto.minMs };
    if (dto.status) {
      const base = Number(dto.status[0]) * 100;
      filter.status = dto.status.endsWith('xx')
        ? { $gte: base, $lt: base + 100 }
        : Number(dto.status);
    }
    if (dto.q) {
      const re = new RegExp(escapeRegex(dto.q.trim()), 'i');
      filter.$or = [{ route: re }, { path: re }, { page: re }];
    }

    const [items, total] = await Promise.all([
      this.requests
        .find(filter)
        .sort({ ts: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.requests.countDocuments(filter),
    ]);
    const emails = await this.emails(items.map((i) => i.accountId));
    return {
      items: items.map(({ _id, ...item }) => ({
        ...item,
        id: _id.toString(),
        accountId: item.accountId?.toString() ?? null,
        email: item.accountId ? (emails.get(item.accountId.toString()) ?? null) : null,
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** Помилки, згруповані за відбитком: скільки разів, коли, де, кого зачепило. */
  async errorGroups(dto: ListErrorGroupsDto & { limit?: number }) {
    const w = this.window(dto.range ?? '7d');
    const match: QueryFilter<ErrorLog> = { ts: { $gte: w.from } };
    if (dto.source) match.source = dto.source;
    if (dto.level) match.level = dto.level;
    if (dto.q) match.message = new RegExp(escapeRegex(dto.q.trim()), 'i');

    const pipeline: PipelineStage[] = [
      { $match: match },
      { $sort: { ts: -1 } },
      {
        $group: {
          _id: '$fingerprint',
          count: { $sum: 1 },
          lastSeen: { $first: '$ts' },
          firstSeen: { $min: '$ts' },
          message: { $first: '$message' },
          name: { $first: '$name' },
          source: { $first: '$source' },
          level: { $first: '$level' },
          context: { $first: '$context' },
          status: { $first: '$status' },
          code: { $first: '$code' },
          method: { $first: '$method' },
          route: { $first: '$route' },
          stack: { $first: '$stack' },
          pages: { $addToSet: '$page' },
          accounts: { $addToSet: '$accountId' },
          ips: { $addToSet: '$ip' },
          series: { $push: this.bucket(w) },
        },
      },
      { $sort: { lastSeen: -1 } },
      { $limit: dto.limit ?? 200 },
    ];

    const [rows, bySource] = await Promise.all([
      this.errors.aggregate<ErrorGroupRow>(pipeline),
      this.errors.aggregate<{ _id: string; count: number }>([
        { $match: { ts: { $gte: w.from } } },
        { $group: { _id: '$source', count: { $sum: 1 } } },
      ]),
    ]);

    return {
      range: dto.range ?? '7d',
      bySource: Object.fromEntries(bySource.map((r) => [r._id, r.count])),
      groups: rows.map((r) => {
        const spark = new Array<number>(w.points).fill(0);
        for (const i of r.series) if (i >= 0 && i < w.points) spark[i]++;
        return {
          fingerprint: r._id,
          count: r.count,
          firstSeen: r.firstSeen,
          lastSeen: r.lastSeen,
          message: r.message,
          name: (r.name as string) ?? null,
          source: r.source,
          level: r.level,
          context: (r.context as string) ?? null,
          status: (r.status as number) ?? null,
          code: (r.code as string) ?? null,
          method: (r.method as string) ?? null,
          route: (r.route as string) ?? null,
          stack: (r.stack as string) ?? null,
          pages: (r.pages as string[]).filter(Boolean).slice(0, 5),
          accountsCount: r.accounts.filter(Boolean).length,
          ipsCount: r.ips.filter(Boolean).length,
          spark,
        };
      }),
    };
  }

  async errorOccurrences(fingerprint: string, dto: ErrorOccurrencesDto) {
    if (!/^[0-9a-f]{16}$/.test(fingerprint)) throw new BadRequestException('bad_fingerprint');
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 30;
    const filter = { fingerprint };
    const [items, total] = await Promise.all([
      this.errors
        .find(filter)
        .sort({ ts: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.errors.countDocuments(filter),
    ]);
    const emails = await this.emails(items.map((i) => i.accountId));
    return {
      items: items.map(({ _id, ...item }) => ({
        ...item,
        id: _id.toString(),
        accountId: item.accountId?.toString() ?? null,
        email: item.accountId ? (emails.get(item.accountId.toString()) ?? null) : null,
      })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async listSecurity(dto: ListSecurityEventsDto) {
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 50;
    const since = { ts: { $gte: this.window(dto.range ?? '7d').from } };
    const filter: QueryFilter<SecurityEvent> = { ...since };
    if (dto.type) filter.type = dto.type;
    if (dto.ip) filter.ip = dto.ip;
    if (dto.q) {
      const re = new RegExp(escapeRegex(dto.q.trim().toLowerCase()), 'i');
      filter.$or = [{ email: re }, { admin: re }];
    }

    const [items, total, byType] = await Promise.all([
      this.security
        .find(filter)
        .sort({ ts: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      this.security.countDocuments(filter),
      this.security.aggregate<{ _id: string; count: number }>([
        { $match: since },
        { $group: { _id: '$type', count: { $sum: 1 } } },
      ]),
    ]);
    const emails = await this.emails(items.map((i) => i.accountId));
    return {
      items: items.map(({ _id, ...item }) => ({
        ...item,
        id: _id.toString(),
        accountId: item.accountId?.toString() ?? null,
        accountEmail: item.accountId ? (emails.get(item.accountId.toString()) ?? null) : null,
      })),
      byType: Object.fromEntries(byType.map((r) => [r._id, r.count])),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** Усе про одну IP-адресу або один акаунт: активність, маршрути, браузери, зв'язки, події. */
  async actor(dto: ActorLogsDto) {
    if (!dto.ip === !dto.accountId) throw new BadRequestException('ip_or_account_required');
    const range = dto.range ?? '14d';
    const w = this.window(range);
    const accountId = dto.accountId ? new Types.ObjectId(dto.accountId) : undefined;
    const who: QueryFilter<RequestLog> = dto.ip ? { ip: dto.ip } : { accountId };
    const match = { ...who, ts: { $gte: w.from } };

    const account = accountId
      ? await this.accounts
          .findById(accountId)
          .select('email createdAt locale telegram.username')
          .lean<{
            email: string;
            createdAt?: Date;
            locale?: string;
            telegram?: { username?: string | null };
          }>()
      : null;
    const profiles = accountId
      ? await this.profiles
          .find({ accountId })
          .select('name lastName type isBlocked blockedUntil')
          .lean<
            {
              _id: Types.ObjectId;
              name: string;
              lastName?: string;
              type: string;
              isBlocked?: boolean;
              blockedUntil?: Date | null;
            }[]
          >()
      : [];

    const securityFilter: QueryFilter<SecurityEvent> = dto.ip
      ? { ip: dto.ip }
      : { $or: [{ accountId }, ...(account?.email ? [{ email: account.email }] : [])] };
    const errorFilter: QueryFilter<ErrorLog> = dto.ip ? { ip: dto.ip } : { accountId };

    const [[facet], recent, security, errorRows] = await Promise.all([
      this.requests.aggregate<ActorFacet>([
        { $match: match },
        {
          $facet: {
            totals: [
              {
                $group: {
                  _id: null,
                  requests: { $sum: 1 },
                  errors4xx: sumIf(is4xx),
                  errors5xx: sumIf(is5xx),
                  rateLimited: sumIf(is429),
                  avgMs: { $avg: '$durationMs' },
                  firstSeen: { $min: '$ts' },
                  lastSeen: { $max: '$ts' },
                },
              },
            ],
            series: [
              {
                $group: {
                  _id: this.bucket(w),
                  requests: { $sum: 1 },
                  errors: sumIf(is5xx),
                  warnings: sumIf(is4xx),
                },
              },
            ],
            routes: [
              {
                $group: {
                  _id: { method: '$method', route: '$route' },
                  count: { $sum: 1 },
                  errors: sumIf({ $gte: ['$status', 400] }),
                  avgMs: { $avg: '$durationMs' },
                },
              },
              { $sort: { count: -1 } },
              { $limit: 15 },
            ],
            statuses: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
            agents: [
              {
                $group: {
                  _id: '$ua',
                  count: { $sum: 1 },
                  browser: { $first: '$browser' },
                  os: { $first: '$os' },
                  device: { $first: '$device' },
                  kind: { $first: '$kind' },
                  lastSeen: { $max: '$ts' },
                },
              },
              { $sort: { count: -1 } },
              { $limit: 8 },
            ],
            related: [
              ...(dto.ip ? [{ $match: { accountId: { $exists: true } } }] : []),
              {
                $group: {
                  _id: dto.ip ? '$accountId' : '$ip',
                  count: { $sum: 1 },
                  lastSeen: { $max: '$ts' },
                },
              },
              { $sort: { count: -1 } },
              { $limit: 20 },
            ],
            pages: [
              { $match: { page: { $exists: true } } },
              { $group: { _id: '$page', count: { $sum: 1 } } },
              { $sort: { count: -1 } },
              { $limit: 10 },
            ],
          },
        },
      ]),
      this.requests.find(match).sort({ ts: -1 }).limit(30).lean(),
      this.security.find(securityFilter).sort({ ts: -1 }).limit(50).lean(),
      this.errors.aggregate<ActorErrorRow>([
        { $match: { ...errorFilter, ts: { $gte: w.from } } },
        { $sort: { ts: -1 } },
        {
          $group: {
            _id: '$fingerprint',
            count: { $sum: 1 },
            lastSeen: { $first: '$ts' },
            message: { $first: '$message' },
            source: { $first: '$source' },
            route: { $first: '$route' },
            page: { $first: '$page' },
          },
        },
        { $sort: { lastSeen: -1 } },
        { $limit: 10 },
      ]),
    ]);

    const related = facet.related;
    const emails = dto.ip ? await this.emails(related.map((r) => r._id as Types.ObjectId)) : null;
    const totals: Partial<ActorTotals> = facet.totals[0] ?? {};
    const failedLogins = security.filter((e) =>
      ['login_failed', 'admin_login_failed'].includes(e.type),
    ).length;

    return {
      range,
      ip: dto.ip ?? null,
      accountId: dto.accountId ?? null,
      account: account
        ? {
            email: account.email,
            createdAt: account.createdAt ?? null,
            locale: account.locale ?? null,
            telegram: account.telegram?.username ?? null,
            profiles: profiles.map((p) => ({
              id: p._id.toString(),
              name: [p.name, p.lastName].filter(Boolean).join(' '),
              type: p.type,
              blocked: !!p.isBlocked && (!p.blockedUntil || p.blockedUntil > new Date()),
            })),
          }
        : null,
      totals: {
        requests: totals.requests ?? 0,
        errors4xx: totals.errors4xx ?? 0,
        errors5xx: totals.errors5xx ?? 0,
        rateLimited: totals.rateLimited ?? 0,
        avgMs: Math.round(totals.avgMs ?? 0),
        firstSeen: totals.firstSeen ?? null,
        lastSeen: totals.lastSeen ?? null,
        failedLogins,
      },
      flags:
        dto.ip && totals.requests
          ? this.ipFlags(
              {
                _id: dto.ip,
                requests: totals.requests,
                errors4xx: totals.errors4xx ?? 0,
                rateLimited: totals.rateLimited ?? 0,
                kinds: facet.agents.map((a) => a.kind),
              },
              related.length,
              failedLogins,
              RANGES[range].ms / HOUR,
            )
          : [],
      series: this.fill(w, facet.series, { requests: 0, errors: 0, warnings: 0 }),
      routes: facet.routes.map((r) => ({
        method: r._id.method,
        route: r._id.route,
        count: r.count,
        errors: r.errors,
        avgMs: Math.round(r.avgMs),
      })),
      statuses: facet.statuses
        .map((r) => ({ status: r._id, count: r.count }))
        .sort((a, b) => a.status - b.status),
      agents: facet.agents.map((a) => ({
        ua: (a._id as string) ?? null,
        count: a.count,
        browser: (a.browser as string) ?? null,
        os: (a.os as string) ?? null,
        device: (a.device as string) ?? null,
        kind: a.kind,
        lastSeen: a.lastSeen,
      })),
      related: related.map((r) =>
        dto.ip
          ? {
              accountId: r._id.toString(),
              email: emails?.get(r._id.toString()) ?? null,
              count: r.count,
              lastSeen: r.lastSeen,
            }
          : { ip: r._id as string, count: r.count, lastSeen: r.lastSeen },
      ),
      pages: facet.pages.map((p) => ({
        page: p._id,
        count: p.count,
      })),
      recent: recent.map(({ _id, ...item }) => ({
        ...item,
        id: _id.toString(),
        accountId: item.accountId?.toString() ?? null,
      })),
      security: security.map(({ _id, ...e }) => ({
        ...e,
        id: _id.toString(),
        accountId: e.accountId?.toString() ?? null,
      })),
      errors: errorRows.map((r) => ({
        fingerprint: r._id,
        count: r.count,
        lastSeen: r.lastSeen,
        message: r.message,
        source: r.source,
        route: (r.route as string) ?? null,
        page: (r.page as string) ?? null,
      })),
    };
  }
}
