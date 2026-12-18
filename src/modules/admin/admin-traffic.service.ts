import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';

export type TrafficRange = '7d' | '30d' | '90d';

const RANGE_DAYS: Record<TrafficRange, number> = { '7d': 7, '30d': 30, '90d': 90 };
const CACHE_TTL_MS = 5 * 60 * 1000;
const API = 'https://analyticsdata.googleapis.com/v1beta';
const SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';

export interface TrafficBreakdownRow {
  label: string;
  value: number;
}

export interface TrafficReport {
  configured: true;
  range: TrafficRange;
  visitors: number;
  pageviews: number;
  sessions: number;
  onlineNow: number;
  series: { date: string; visitors: number; pageviews: number }[];
  sources: TrafficBreakdownRow[];
  devices: TrafficBreakdownRow[];
  countries: TrafficBreakdownRow[];
  topPaths: TrafficBreakdownRow[];
  generatedAt: string;
}

export type TrafficResponse = TrafficReport | { configured: false };

interface GaRow {
  dimensionValues?: { value?: string }[];
  metricValues?: { value?: string }[];
}
interface GaReport {
  rows?: GaRow[];
  totals?: GaRow[];
}

const num = (v: string | undefined) => Number(v) || 0;

interface GaClient {
  request<T>(opts: { url: string; method: 'POST'; data: unknown }): Promise<{ data: T }>;
}

const decode = <T>(b64: string) => JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as T;

/** Звіти з GA4 Data API для сторінки «Аналітика → Трафік». */
@Injectable()
export class AdminTrafficService {
  private readonly logger = new Logger(AdminTrafficService.name);
  private readonly cache = new Map<TrafficRange, { at: number; data: TrafficReport }>();
  private client: GaClient | null = null;

  constructor(private readonly config: ConfigService) {}

  private get propertyId(): string {
    return this.config.get<string>('ga.propertyId') ?? '';
  }

  private get oauthB64(): string {
    return this.config.get<string>('ga.oauthB64') ?? '';
  }

  private get serviceAccountKeyB64(): string {
    return this.config.get<string>('ga.serviceAccountKeyB64') ?? '';
  }

  isConfigured(): boolean {
    return /^\d+$/.test(this.propertyId) && !!(this.oauthB64 || this.serviceAccountKeyB64);
  }

  /** OAuth власника GA має пріоритет над сервісним акаунтом. */
  private async getClient(): Promise<GaClient> {
    if (this.client) return this.client;
    if (this.oauthB64) {
      const c = decode<{ client_id: string; client_secret: string; refresh_token: string }>(
        this.oauthB64,
      );
      const oauth = new OAuth2Client(c.client_id, c.client_secret);
      oauth.setCredentials({ refresh_token: c.refresh_token });
      this.client = oauth;
    } else {
      const k = decode<{ client_email: string; private_key: string }>(this.serviceAccountKeyB64);
      const auth = new GoogleAuth({
        credentials: { client_email: k.client_email, private_key: k.private_key },
        scopes: [SCOPE],
      });
      this.client = await auth.getClient();
    }
    return this.client;
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const client = await this.getClient();
    const res = await client.request<T>({
      url: `${API}/properties/${this.propertyId}:${path}`,
      method: 'POST',
      data: body,
    });
    return res.data;
  }

  async getTraffic(range: TrafficRange): Promise<TrafficResponse> {
    if (!this.isConfigured()) return { configured: false };

    const cached = this.cache.get(range);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data;

    try {
      const data = await this.fetchReport(range);
      this.cache.set(range, { at: Date.now(), data });
      return data;
    } catch (error) {
      const message = (error as { response?: { data?: { error?: { message?: string } } } })
        ?.response?.data?.error?.message;
      this.logger.error(`GA4 request failed: ${message ?? (error as Error).message}`);
      if (cached) return cached.data;
      throw new ServiceUnavailableException('analytics_unavailable');
    }
  }

  private async fetchReport(range: TrafficRange): Promise<TrafficReport> {
    const days = RANGE_DAYS[range];
    const dateRanges = [{ startDate: `${days - 1}daysAgo`, endDate: 'today' }];
    const breakdown = (dimension: string, metric: string, limit: number) => ({
      dateRanges,
      dimensions: [{ name: dimension }],
      metrics: [{ name: metric }],
      orderBys: [{ metric: { metricName: metric }, desc: true }],
      limit,
    });

    const [batch, realtime] = await Promise.all([
      this.post<{ reports?: GaReport[] }>('batchRunReports', {
        requests: [
          {
            dateRanges,
            dimensions: [{ name: 'date' }],
            metrics: [{ name: 'activeUsers' }, { name: 'screenPageViews' }, { name: 'sessions' }],
            metricAggregations: ['TOTAL'],
            limit: 400,
          },
          breakdown('sessionDefaultChannelGroup', 'sessions', 8),
          breakdown('deviceCategory', 'sessions', 5),
          breakdown('country', 'sessions', 8),
          breakdown('pagePath', 'screenPageViews', 10),
        ],
      }),
      this.post<GaReport>('runRealtimeReport', { metrics: [{ name: 'activeUsers' }] }).catch(
        () => ({}) as GaReport,
      ),
    ]);

    const [trend, sources, devices, countries, paths] = batch.reports ?? [];
    const totals = trend?.totals?.[0]?.metricValues ?? [];
    const byDate = new Map(
      (trend?.rows ?? []).map((row) => [
        row.dimensionValues?.[0]?.value ?? '',
        {
          visitors: num(row.metricValues?.[0]?.value),
          pageviews: num(row.metricValues?.[1]?.value),
        },
      ]),
    );

    return {
      configured: true,
      range,
      visitors: num(totals[0]?.value),
      pageviews: num(totals[1]?.value),
      sessions: num(totals[2]?.value),
      onlineNow: num(realtime.rows?.[0]?.metricValues?.[0]?.value),
      series: this.lastDays(days).map((day) => ({
        date: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`,
        ...(byDate.get(day) ?? { visitors: 0, pageviews: 0 }),
      })),
      sources: this.rows(sources),
      devices: this.rows(devices),
      countries: this.rows(countries),
      topPaths: this.rows(paths),
      generatedAt: new Date().toISOString(),
    };
  }

  private rows(report: GaReport | undefined): TrafficBreakdownRow[] {
    return (report?.rows ?? []).map((row) => ({
      label: row.dimensionValues?.[0]?.value || '(not set)',
      value: num(row.metricValues?.[0]?.value),
    }));
  }

  /** Дні діапазону як YYYYMMDD у часовому поясі ресурсу, щоб заповнити дні без візитів нулями. */
  private lastDays(days: number): string[] {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: this.config.get<string>('ga.timeZone') ?? 'Europe/Kyiv',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const result: string[] = [];
    for (let i = days - 1; i >= 0; i--) {
      result.push(fmt.format(new Date(Date.now() - i * 86_400_000)).replaceAll('-', ''));
    }
    return result;
  }
}
