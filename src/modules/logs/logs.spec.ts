import { EventEmitter } from 'events';
import { JwtService } from '@nestjs/jwt';
import {
  errorFingerprint,
  normalizePath,
  pageOf,
  parseLoggerCall,
  parseUserAgent,
  redactSecrets,
  redactUrl,
} from './log-utils';
import { HttpException, HttpStatus } from '@nestjs/common';
import { HttpExceptionFilter } from '../../common/filters/http-exception.filter';
import { securityEventFor } from './security-events';
import { RequestIdentityService } from './request-identity.service';
import { RequestLoggingMiddleware } from './request-logging.middleware';
import { AppLogger } from './app-logger';

const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

describe('log utils', () => {
  it('turns ids, numbers and tokens into placeholders for unmatched routes', () => {
    expect(normalizePath('/api/requests/65f1a2b3c4d5e6f7a8b9c0d1/images/3?x=1')).toBe(
      '/api/requests/:id/images/:n',
    );
    expect(normalizePath('/wp-login.php')).toBe('/wp-login.php');
    expect(normalizePath(`/reset/${'a'.repeat(40)}`)).toBe('/reset/:token');
  });

  it('masks secrets in query strings and long path tokens', () => {
    expect(redactUrl('/api/auth/google/callback?code=abc&state=1')).toBe(
      '/api/auth/google/callback?code=***&state=1',
    );
    expect(redactUrl('/api/x?refresh_token=t&page=2')).toBe('/api/x?refresh_token=***&page=2');
    expect(redactUrl(`/api/confirm/${'b'.repeat(40)}`)).toBe('/api/confirm/:token');
  });

  it('takes the page from X-Page, falling back to the Referer path', () => {
    expect(pageOf('/uk/requests/1?tab=a', 'https://shukayu.com.ua/other')).toBe('/uk/requests/1');
    expect(pageOf(undefined, 'https://shukayu.com.ua/uk/profile?x=1')).toBe('/uk/profile');
    expect(pageOf('javascript:alert(1)', 'not a url')).toBeUndefined();
  });

  it('recognises browsers, phones, bots and scripts', () => {
    expect(parseUserAgent(CHROME)).toMatchObject({ kind: 'web', browser: 'Chrome 131', device: 'desktop' });
    expect(parseUserAgent(IPHONE)).toMatchObject({ kind: 'web', os: 'iOS 18', device: 'mobile' });
    expect(parseUserAgent('Googlebot/2.1 (+http://www.google.com/bot.html)').kind).toBe('bot');
    expect(parseUserAgent('curl/8.4.0').kind).toBe('tool');
    expect(parseUserAgent('python-requests/2.31').kind).toBe('tool');
    expect(parseUserAgent(undefined).kind).toBe('tool');
  });

  it('gives the same fingerprint to the same error with different ids and lines', () => {
    const a = errorFingerprint(
      'app',
      'Svc',
      'Request 65f1a2b3c4d5e6f7a8b9c0d1 not found after 3 tries',
      'Error\n    at Svc.run (/app/dist/svc.js:10:5)',
    );
    const b = errorFingerprint(
      'app',
      'Svc',
      'Request 65f1a2b3c4d5e6f7a8b9c0d2 not found after 5 tries',
      'Error\n    at Svc.run (/app/dist/svc.js:12:9)',
    );
    const other = errorFingerprint('app', 'Svc', 'Mail transport closed', undefined);
    expect(a).toBe(b);
    expect(a).not.toBe(other);
  });

  it('reads Nest logger arguments: message, Error or stack, context', () => {
    const error = new Error('socket hang up');
    expect(parseLoggerCall('Failed to send', [error, 'MailService'])).toMatchObject({
      message: 'Failed to send: socket hang up',
      context: 'MailService',
      stack: error.stack,
      name: 'Error',
    });
    expect(parseLoggerCall('Boom', ['Error: x\n    at y', 'Ctx'])).toMatchObject({
      message: 'Boom',
      context: 'Ctx',
      stack: 'Error: x\n    at y',
    });
    expect(parseLoggerCall('Just a warning', [undefined, 'Ctx'])).toMatchObject({
      message: 'Just a warning',
      context: 'Ctx',
    });
  });
});

describe('secret redaction', () => {
  it('masks JWTs, bearer tokens and password assignments in error text', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI2YjI4NDZjMjgwZmE2MzExYzJiMDlhY2QifQ.c2lnbmF0dXJl';
    expect(redactSecrets(`E11000 dup key: { token: "${jwt.slice(0, 60)}..." }`)).toBe(
      'E11000 dup key: { token: "[jwt]" }',
    );
    expect(redactSecrets(`auth failed for Bearer ${jwt}`)).toBe('auth failed for Bearer [jwt]');
    expect(redactSecrets('auth failed for Bearer abcDEF123456ghiJKL789')).toBe(
      'auth failed for Bearer [token]',
    );
    expect(redactSecrets('connect failed: password=hunter22 host=db')).toBe(
      'connect failed: password=[hidden] host=db',
    );
  });
});

describe('HttpExceptionFilter', () => {
  const filter = new HttpExceptionFilter();
  jest.spyOn((filter as unknown as { logger: { error: () => void } }).logger, 'error').mockImplementation(() => {});

  function handle(exception: unknown) {
    const res = {
      locals: { requestId: 'req-1' } as Record<string, unknown>,
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ method: 'POST', url: '/api/auth/login' }),
      }),
    };
    filter.catch(exception, host as never);
    return { res, body: res.json.mock.calls[0][0] as { error: Record<string, unknown> } };
  }

  it('hides internal error text from the client but keeps it for the log', () => {
    const { res, body } = handle(new Error('E11000 duplicate key error collection: refreshtokens'));
    expect(res.status).toHaveBeenCalledWith(500);
    expect(body.error).toEqual({
      message: 'Internal server error',
      code: 'INTERNAL_SERVER_ERROR',
      requestId: 'req-1',
    });
    expect(res.locals.logError).toMatchObject({
      message: 'E11000 duplicate key error collection: refreshtokens',
      name: 'Error',
    });
  });

  it('passes expected HTTP errors through unchanged, without a stack', () => {
    const { res, body } = handle(
      new HttpException({ message: 'Invalid credentials', code: 'Unauthorized' }, HttpStatus.UNAUTHORIZED),
    );
    expect(res.status).toHaveBeenCalledWith(401);
    expect(body.error).toEqual({ message: 'Invalid credentials', code: 'Unauthorized' });
    expect(res.locals.logError).toMatchObject({ message: 'Invalid credentials', stack: undefined });
  });
});

describe('security events', () => {
  const ev = (method: string, route: string, status: number, forgedToken = false) =>
    securityEventFor({ method, route, status, forgedToken });

  it('classifies logins, resets and admin access', () => {
    expect(ev('POST', '/api/auth/login', 401)).toBe('login_failed');
    expect(ev('POST', '/api/auth/login', 200)).toBe('login_success');
    expect(ev('POST', '/api/auth/login', 429)).toBe('rate_limited');
    expect(ev('POST', '/api/admin/auth/login', 429)).toBe('admin_login_failed');
    expect(ev('POST', '/api/admin/auth/login', 201)).toBe('admin_login');
    expect(ev('GET', '/api/admin/logs/overview', 403)).toBe('admin_forbidden');
    expect(ev('POST', '/api/auth/forgot-password', 200)).toBe('password_reset_requested');
    expect(ev('POST', '/api/auth/reset-password', 400)).toBe('password_reset_failed');
    expect(ev('POST', '/api/telegram/webhook', 401)).toBe('webhook_rejected');
    expect(ev('GET', '/api/users/me', 401, true)).toBe('invalid_token');
  });

  it('ignores ordinary traffic and expired sessions', () => {
    expect(ev('GET', '/api/requests', 200)).toBeNull();
    expect(ev('GET', '/api/users/me', 401)).toBeNull();
    expect(ev('GET', '/api/missing', 404)).toBeNull();
  });
});

describe('RequestLoggingMiddleware', () => {
  const secret = 'test-access-secret';
  const jwt = new JwtService({});
  const config = { get: (key: string) => (key === 'jwt.secret' ? secret : undefined) };
  const identity = new RequestIdentityService(config as never);
  const writer = { request: jest.fn(), error: jest.fn(), securityEvent: jest.fn() };
  const middleware = new RequestLoggingMiddleware(writer as never, identity);

  beforeEach(() => jest.clearAllMocks());

  function run(req: Record<string, unknown>, respond: (res: any) => void) {
    const res: any = new EventEmitter();
    res.locals = {};
    res.statusCode = 200;
    res.writableFinished = true;
    res.setHeader = jest.fn();
    const request = {
      method: 'GET',
      originalUrl: '/api/requests',
      ip: '::ffff:203.0.113.7',
      socket: {},
      headers: { 'user-agent': CHROME },
      ...req,
    };
    const next = jest.fn();
    middleware.use(request as never, res, next);
    expect(next).toHaveBeenCalled();
    respond(res);
    res.emit('finish');
    res.emit('close');
    return res;
  }

  it('records the route pattern, account from a valid token, page and browser once', () => {
    const accountId = '65f1a2b3c4d5e6f7a8b9c0d1';
    const token = jwt.sign({ sub: accountId }, { secret });
    const res = run(
      {
        originalUrl: '/api/requests/65f1a2b3c4d5e6f7a8b9c0d9?lang=en',
        route: { path: '/api/requests/:id' },
        headers: { 'user-agent': CHROME, authorization: `Bearer ${token}`, 'x-page': '/uk/r/1' },
      },
      () => {},
    );
    expect(res.setHeader).toHaveBeenCalledWith('X-Request-Id', expect.any(String));
    expect(writer.request).toHaveBeenCalledTimes(1);
    expect(writer.request.mock.calls[0][0]).toMatchObject({
      method: 'GET',
      route: '/api/requests/:id',
      path: '/api/requests/65f1a2b3c4d5e6f7a8b9c0d9?lang=en',
      status: 200,
      ip: '203.0.113.7',
      kind: 'web',
      page: '/uk/r/1',
      browser: 'Chrome 131',
    });
    expect(String(writer.request.mock.calls[0][0].accountId)).toBe(accountId);
    expect(writer.securityEvent).not.toHaveBeenCalled();
  });

  it('marks requests from the site server and skips the logs page itself', () => {
    run({ ip: '127.0.0.1' }, () => {});
    expect(writer.request.mock.calls[0][0].kind).toBe('server');

    writer.request.mockClear();
    run({ originalUrl: '/api/admin/logs/overview?range=24h' }, () => {});
    expect(writer.request).not.toHaveBeenCalled();
  });

  it('writes a failed login with the attempted email', () => {
    run(
      {
        method: 'POST',
        originalUrl: '/api/auth/login',
        route: { path: '/api/auth/login' },
        body: { email: ' Olena@Example.com ', password: 'secret' },
      },
      (res) => {
        res.statusCode = 401;
        res.locals.logError = { code: 'Unauthorized', message: 'Invalid credentials' };
      },
    );
    expect(writer.securityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'login_failed',
        email: 'olena@example.com',
        ip: '203.0.113.7',
        reason: 'Invalid credentials',
      }),
    );
    expect(JSON.stringify(writer.securityEvent.mock.calls)).not.toContain('secret');
    expect(writer.request.mock.calls[0][0]).toMatchObject({
      status: 401,
      errorMessage: 'Invalid credentials',
    });
  });

  it('flags a token signed with someone else’s secret', () => {
    const forged = jwt.sign({ sub: '65f1a2b3c4d5e6f7a8b9c0d1' }, { secret: 'not-ours' });
    run(
      {
        originalUrl: '/api/users/me',
        route: { path: '/api/users/me' },
        headers: { 'user-agent': CHROME, authorization: `Bearer ${forged}` },
      },
      (res) => {
        res.statusCode = 401;
      },
    );
    expect(writer.request.mock.calls[0][0].accountId).toBeUndefined();
    expect(writer.securityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'invalid_token' }),
    );
  });

  it('stores 5xx with its stack in error_logs, linked by fingerprint', () => {
    run({ route: { path: '/api/requests' } }, (res) => {
      res.statusCode = 500;
      res.locals.logError = {
        code: 'TypeError',
        name: 'TypeError',
        message: 'Cannot read properties of undefined',
        stack: 'TypeError: Cannot read\n    at RequestsService.find (/app/dist/x.js:1:1)',
      };
    });
    const error = writer.error.mock.calls[0][0];
    expect(error).toMatchObject({ source: 'http', status: 500, route: '/api/requests' });
    expect(error.stack).toContain('RequestsService.find');
    expect(writer.request.mock.calls[0][0].fingerprint).toBe(error.fingerprint);
  });

  it('records a request the client abandoned as 499', () => {
    const res: any = new EventEmitter();
    res.locals = {};
    res.statusCode = 200;
    res.writableFinished = false;
    res.setHeader = jest.fn();
    middleware.use(
      { method: 'GET', originalUrl: '/api/requests', ip: '1.2.3.4', socket: {}, headers: {} } as never,
      res,
      jest.fn(),
    );
    res.emit('close');
    expect(writer.request.mock.calls[0][0].status).toBe(499);
  });
});

describe('AppLogger', () => {
  it('stores errors and warnings outside requests, but not request errors', () => {
    const writer = { error: jest.fn() };
    const logger = new AppLogger();
    jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    logger.attach(writer as never);

    logger.error('Delivery failed', new Error('ETIMEDOUT'), 'NotificationDeliveryService');
    logger.warn('Webhook is not registered', 'TelegramBootstrapService');
    logger.error('GET /api/x - 500 - boom', 'stack\n  at x', 'HttpExceptionFilter');
    logger.log('Started', 'Bootstrap');

    expect(writer.error).toHaveBeenCalledTimes(2);
    expect(writer.error.mock.calls[0][0]).toMatchObject({
      source: 'app',
      level: 'error',
      context: 'NotificationDeliveryService',
      message: 'Delivery failed: ETIMEDOUT',
    });
    expect(writer.error.mock.calls[1][0]).toMatchObject({ level: 'warn' });
    jest.restoreAllMocks();
  });
});
