import mongoose, { Connection, Model, Types } from 'mongoose';
import {
  RequestLog,
  RequestLogDocument,
  RequestLogSchema,
} from '../../database/schemas/request-log.schema';
import {
  ErrorLog,
  ErrorLogDocument,
  ErrorLogSchema,
} from '../../database/schemas/error-log.schema';
import {
  SecurityEvent,
  SecurityEventDocument,
  SecurityEventSchema,
} from '../../database/schemas/security-event.schema';
import { Account, AccountDocument, AccountSchema } from '../../database/schemas/account.schema';
import { Profile, ProfileDocument, ProfileSchema } from '../../database/schemas/profile.schema';
import { LogWriterService } from '../logs/log-writer.service';
import { AdminLogsService } from './admin-logs.service';

/**
 * Запис журналів і звіти адмінки на справжній MongoDB.
 * Запуск: MONGO_TEST_URI="mongodb://127.0.0.1:27027/shukayu_test?directConnection=true" npx jest admin-logs
 */
const uri = process.env.MONGO_TEST_URI;
const describeWithDb = uri ? describe : describe.skip;

describeWithDb('Admin logs on a real MongoDB', () => {
  let connection: Connection;
  let requests: Model<RequestLogDocument>;
  let errors: Model<ErrorLogDocument>;
  let security: Model<SecurityEventDocument>;
  let accounts: Model<AccountDocument>;
  let writer: LogWriterService;
  let service: AdminLogsService;
  let olenaId: Types.ObjectId;

  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

  beforeAll(async () => {
    connection = await mongoose.createConnection(uri!, { dbName: 'shukayu_test_logs' }).asPromise();
    requests = connection.model(
      RequestLog.name,
      RequestLogSchema,
    ) as unknown as Model<RequestLogDocument>;
    errors = connection.model(ErrorLog.name, ErrorLogSchema) as unknown as Model<ErrorLogDocument>;
    security = connection.model(
      SecurityEvent.name,
      SecurityEventSchema,
    ) as unknown as Model<SecurityEventDocument>;
    accounts = connection.model(Account.name, AccountSchema) as unknown as Model<AccountDocument>;
    const profiles = connection.model(
      Profile.name,
      ProfileSchema,
    ) as unknown as Model<ProfileDocument>;
    await Promise.all([requests.syncIndexes(), errors.syncIndexes(), security.syncIndexes()]);
    writer = new LogWriterService(requests, errors, security);
    service = new AdminLogsService(requests, errors, security, accounts, profiles);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await Promise.all([
      requests.deleteMany({}),
      errors.deleteMany({}),
      security.deleteMany({}),
      accounts.deleteMany({}),
    ]);
    const olena = await accounts.create({ email: 'olena@example.com', password: 'x' });
    olenaId = olena._id;

    const base = { method: 'GET', durationMs: 20, kind: 'web' as const, browser: 'Chrome 131' };
    // Звичайна користувачка
    for (let i = 0; i < 5; i++) {
      writer.request({
        ...base,
        ts: minutesAgo(10 + i),
        requestId: `r${i}`,
        route: '/api/requests',
        path: '/api/requests',
        status: 200,
        ip: '198.51.100.1',
        accountId: olenaId,
        page: '/uk/requests',
      });
    }
    // Сканер: багато 404 з одного IP, скрипт без браузера
    for (let i = 0; i < 25; i++) {
      writer.request({
        ...base,
        kind: 'tool',
        browser: undefined,
        ts: minutesAgo(5),
        requestId: `s${i}`,
        route: `/wp-admin/${i}.php`,
        path: `/wp-admin/${i}.php`,
        status: 404,
        ip: '203.0.113.66',
        ua: 'python-requests/2.31',
      });
    }
    // Повільний маршрут з помилкою 500
    writer.request({
      ...base,
      ts: minutesAgo(3),
      requestId: 'e1',
      route: '/api/proposals/:id',
      path: '/api/proposals/1',
      status: 500,
      durationMs: 900,
      ip: '198.51.100.1',
      accountId: olenaId,
      page: '/uk/proposals/1',
      fingerprint: 'aaaaaaaaaaaaaaaa',
    });
    // Сервер сайту (SSR)
    writer.request({
      ...base,
      kind: 'server',
      ts: minutesAgo(2),
      requestId: 'ssr',
      route: '/api/categories',
      path: '/api/categories',
      status: 200,
      ip: '127.0.0.1',
    });
    // Старий запис поза періодом
    writer.request({
      ...base,
      ts: minutesAgo(3 * 24 * 60),
      requestId: 'old',
      route: '/api/requests',
      path: '/api/requests',
      status: 200,
      ip: '192.0.2.9',
    });

    for (let i = 0; i < 3; i++) {
      writer.error({
        ts: minutesAgo(3 + i),
        source: 'http',
        level: 'error',
        fingerprint: 'aaaaaaaaaaaaaaaa',
        message: 'Cannot read properties of undefined',
        status: 500,
        route: '/api/proposals/:id',
        page: '/uk/proposals/1',
        ip: '198.51.100.1',
        accountId: olenaId,
        stack: 'TypeError\n    at x',
      });
    }
    writer.error({
      ts: minutesAgo(1),
      source: 'client',
      level: 'error',
      fingerprint: 'bbbbbbbbbbbbbbbb',
      message: 'ChunkLoadError',
      context: 'error',
      page: '/uk/create',
      ip: '198.51.100.2',
    });

    for (let i = 0; i < 6; i++) {
      writer.securityEvent({
        ts: minutesAgo(4),
        type: 'login_failed',
        ip: '203.0.113.66',
        email: `victim${i}@example.com`,
        method: 'POST',
        route: '/api/auth/login',
        status: 401,
      });
    }
    writer.securityEvent({
      ts: minutesAgo(9),
      type: 'login_success',
      ip: '198.51.100.1',
      email: 'olena@example.com',
      status: 200,
    });

    await writer.flush();
  });

  it('writes queued entries without empty fields', async () => {
    expect(await requests.countDocuments()).toBe(33);
    const scanner = await requests.findOne({ requestId: 's0' }).lean();
    expect(scanner).not.toHaveProperty('browser');
    expect(scanner).not.toHaveProperty('accountId');
  });

  it('summarises a period: totals, suspicious IPs, slow and failing routes, errors', async () => {
    const o = await service.overview('24h');

    expect(o.totals).toMatchObject({
      requests: 32,
      errors5xx: 1,
      errors4xx: 25,
      uniqueIps: 3,
      uniqueAccounts: 1,
      failedLogins: 6,
      appErrors: 4,
    });
    expect(o.series).toHaveLength(24);
    expect(o.series.reduce((sum, p) => sum + p.requests, 0)).toBe(32);

    const scanner = o.topIps.find((ip) => ip.ip === '203.0.113.66')!;
    expect(scanner.flags).toEqual(expect.arrayContaining(['scanner', 'brute_force', 'tool']));
    expect(scanner.failedLogins).toBe(6);
    expect(o.topIps.find((ip) => ip.ip === '127.0.0.1')!.flags).toEqual(['server']);

    const user = o.topIps.find((ip) => ip.ip === '198.51.100.1')!;
    expect(user.flags).toEqual([]);
    expect(user.accounts).toEqual([{ id: olenaId.toString(), email: 'olena@example.com' }]);

    expect(o.topAccounts[0]).toMatchObject({
      email: 'olena@example.com',
      requests: 6,
      errors5xx: 1,
    });
    // Маршрут з одним запитом (хоч і 900 мс) не потрапляє в повільні: замало даних
    expect(o.slowRoutes.map((r) => r.route)).not.toContain('/api/proposals/:id');
    expect(o.slowRoutes[0]).toMatchObject({ route: '/api/requests', count: 5, avgMs: 20 });
    expect(o.failingRoutes[0]).toMatchObject({ route: '/api/proposals/:id', errors5xx: 1 });
    expect(o.errorPages[0]).toMatchObject({ page: '/uk/proposals/1', errors5xx: 1 });
    expect(o.security).toMatchObject({ login_failed: 6, login_success: 1 });
    expect(o.topErrors.map((e) => e.fingerprint)).toEqual(['bbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaa']);
  });

  it('filters requests by status class, IP, account and text', async () => {
    const notFound = await service.listRequests({ range: '24h', status: '4xx', limit: 10 });
    expect(notFound.total).toBe(25);
    expect(notFound.items).toHaveLength(10);
    expect(notFound.totalPages).toBe(3);

    const mine = await service.listRequests({ accountId: olenaId.toString() });
    expect(mine.total).toBe(6);
    expect(mine.items[0]).toMatchObject({ status: 500, email: 'olena@example.com' });

    expect((await service.listRequests({ q: 'wp-admin/1' })).total).toBe(11);
    expect((await service.listRequests({ range: '7d', ip: '192.0.2.9' })).total).toBe(1);
    expect((await service.listRequests({ ip: '192.0.2.9' })).total).toBe(0);
  });

  it('groups errors by fingerprint with pages, people and a sparkline', async () => {
    const res = await service.errorGroups({ range: '24h' });
    expect(res.bySource).toEqual({ http: 3, client: 1 });
    const http = res.groups.find((g) => g.fingerprint === 'aaaaaaaaaaaaaaaa')!;
    expect(http).toMatchObject({
      count: 3,
      source: 'http',
      pages: ['/uk/proposals/1'],
      accountsCount: 1,
      ipsCount: 1,
    });
    expect(http.spark.reduce((a, b) => a + b, 0)).toBe(3);

    const onlyClient = await service.errorGroups({ range: '24h', source: 'client' });
    expect(onlyClient.groups.map((g) => g.fingerprint)).toEqual(['bbbbbbbbbbbbbbbb']);

    const occurrences = await service.errorOccurrences('aaaaaaaaaaaaaaaa', {});
    expect(occurrences.total).toBe(3);
    expect(occurrences.items[0]).toMatchObject({
      email: 'olena@example.com',
      stack: 'TypeError\n    at x',
    });
  });

  it('lists security events with counts by type and email search', async () => {
    const all = await service.listSecurity({ range: '24h' });
    expect(all.byType).toEqual({ login_failed: 6, login_success: 1 });
    const one = await service.listSecurity({ q: 'VICTIM3' });
    expect(one.total).toBe(1);
    expect(one.items[0].email).toBe('victim3@example.com');
  });

  it('profiles one IP and one account', async () => {
    const ip = await service.actor({ ip: '203.0.113.66', range: '24h' });
    expect(ip.totals).toMatchObject({ requests: 25, errors4xx: 25, failedLogins: 6 });
    expect(ip.flags).toEqual(expect.arrayContaining(['scanner', 'brute_force']));
    expect(ip.agents[0]).toMatchObject({ ua: 'python-requests/2.31', kind: 'tool' });
    expect(ip.security).toHaveLength(6);

    const acc = await service.actor({ accountId: olenaId.toString(), range: '24h' });
    expect(acc.account).toMatchObject({ email: 'olena@example.com' });
    expect(acc.totals.requests).toBe(6);
    expect(acc.related).toEqual([expect.objectContaining({ ip: '198.51.100.1', count: 6 })]);
    expect(acc.security.map((e) => e.type)).toEqual(['login_success']);
    expect(acc.errors[0]).toMatchObject({ fingerprint: 'aaaaaaaaaaaaaaaa', count: 3 });

    await expect(service.actor({})).rejects.toThrow('ip_or_account_required');
  });
});
