import { createHash } from 'crypto';
import UAParser from 'ua-parser-js';
import type { ClientKind } from './logs.constants';

export const truncate = (value: string | undefined | null, max: number): string | undefined => {
  if (!value) return undefined;
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

const JWT = /eyJ[\w-]{6,}\.[\w-]{6,}(\.{3}|\.[\w-]*)?/g;
const BEARER = /(Bearer\s+)[\w.~+/=-]{12,}/gi;
const SECRET_ASSIGNMENT = /((?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)(?!\[)[^"'\s,}&]{4,}/gi;

/** Маскує токени й паролі в тексті помилок перед записом у журнал. */
export function redactSecrets(text: string | undefined): string | undefined {
  if (!text) return text;
  return text
    .replace(JWT, '[jwt]')
    .replace(BEARER, '$1[token]')
    .replace(SECRET_ASSIGNMENT, '$1[hidden]');
}

/** `::ffff:1.2.3.4` → `1.2.3.4`. */
export function normalizeIp(ip: string | undefined): string {
  if (!ip) return 'unknown';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/** Запити з цієї ж машини: сервер Next.js (SSR, адмін-проксі) або скрипти на VPS. */
export function isLoopback(ip: string): boolean {
  return ip === '::1' || ip.startsWith('127.');
}

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const NUMBER = /^\d+$/;
const LONG_TOKEN = /^[A-Za-z0-9_\-.~%]{32,}$/;
const SECRET_PARAM = /token|code|pass|secret|key|signature|auth|session/i;

function normalizeSegment(segment: string): string {
  if (OBJECT_ID.test(segment)) return ':id';
  if (NUMBER.test(segment)) return ':n';
  if (LONG_TOKEN.test(segment)) return ':token';
  return segment;
}

/** Шлях без значень: для запитів, що не потрапили в жоден маршрут (404, сканери). */
export function normalizePath(pathname: string): string {
  const clean = pathname.split('?')[0] || '/';
  const segments = clean.split('/').map((s) => (s ? normalizeSegment(s) : s));
  return truncate(segments.join('/'), 160) ?? '/';
}

/** Шлях із query для показу: довгі сегменти й секретні параметри замасковані. */
export function redactUrl(url: string): string {
  const [pathname, query] = url.split(/\?(.*)/s, 2);
  const path = pathname
    .split('/')
    .map((s) => (LONG_TOKEN.test(s) ? ':token' : s))
    .join('/');
  if (!query) return truncate(path, 300) ?? '/';
  const params = new URLSearchParams(query);
  for (const key of [...params.keys()]) {
    if (SECRET_PARAM.test(key)) params.set(key, '***');
  }
  return truncate(`${path}?${params.toString()}`, 300) ?? '/';
}

/** Сторінка сайту: заголовок `X-Page` від фронтенду, інакше шлях із Referer. */
export function pageOf(xPage: unknown, referer: unknown): string | undefined {
  const raw = typeof xPage === 'string' && xPage ? xPage : undefined;
  if (raw && raw.startsWith('/')) return truncate(raw.split(/[?#]/)[0], 200);
  if (typeof referer !== 'string' || !referer) return undefined;
  try {
    return truncate(new URL(referer).pathname, 200);
  } catch {
    return undefined;
  }
}

const BOT_UA =
  /bot|crawl|spider|slurp|facebookexternalhit|telegram|whatsapp|preview|lighthouse|headless|monitor|scan/i;
const TOOL_UA = /curl|wget|python|axios|node-fetch|undici|go-http|java\/|okhttp|postman|insomnia|httpie|libwww|php|ruby|perl|scrapy/i;

export interface ParsedAgent {
  kind: Exclude<ClientKind, 'server'>;
  browser?: string;
  os?: string;
  device?: string;
}

const agentCache = new Map<string, ParsedAgent>();
const AGENT_CACHE_LIMIT = 500;

/** Браузер, ОС і тип пристрою з User-Agent (результати кешуються: агентів небагато). */
export function parseUserAgent(ua: string | undefined): ParsedAgent {
  if (!ua) return { kind: 'tool' };
  const cached = agentCache.get(ua);
  if (cached) return cached;

  const result = new UAParser(ua).getResult();
  const join = (name?: string, version?: string) =>
    name ? `${name}${version ? ` ${version.split('.')[0]}` : ''}` : undefined;
  const browser = join(result.browser.name, result.browser.version);
  let kind: ParsedAgent['kind'] = 'web';
  if (BOT_UA.test(ua)) kind = 'bot';
  else if (TOOL_UA.test(ua) || !browser) kind = 'tool';

  const parsed: ParsedAgent = {
    kind,
    browser,
    os: join(result.os.name, result.os.version),
    device:
      kind === 'web'
        ? result.device.type === 'mobile' || result.device.type === 'tablet'
          ? result.device.type
          : 'desktop'
        : undefined,
  };
  if (agentCache.size >= AGENT_CACHE_LIMIT) agentCache.clear();
  agentCache.set(ua, parsed);
  return parsed;
}

/** Повідомлення без змінних частин (id, числа, email, лапки), щоб однакові помилки зливались. */
export function normalizeMessage(message: string): string {
  return message
    .replace(/[0-9a-f]{24}/gi, ':id')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, ':email')
    .replace(/https?:\/\/\S+/g, ':url')
    .replace(/"[^"]{0,200}"|'[^']{0,200}'/g, ':str')
    .replace(/\d+(\.\d+)?/g, ':n')
    .slice(0, 300);
}

/** Перший рядок стеку з кодом (без номерів рядків: вони змінюються з кожним деплоєм). */
export function topFrame(stack: string | undefined): string {
  if (!stack) return '';
  const frame = stack.split('\n').find((line) => /^\s*at\s|@/.test(line));
  if (!frame) return '';
  return frame
    .trim()
    .replace(/\?[^\s)]*/g, '')
    .replace(/:\d+(:\d+)?\)?$/, '')
    .replace(/\/_next\/static\/chunks\/[\w-]+?-[0-9a-f]{8,}/g, '/_next/chunk')
    .slice(0, 200);
}

export function fingerprintOf(parts: (string | number | undefined)[]): string {
  return createHash('sha1')
    .update(parts.map((p) => p ?? '').join('|'))
    .digest('hex')
    .slice(0, 16);
}

/** Відбиток помилки зі стеку: однакові помилки з різними id потрапляють в одну групу. */
export function errorFingerprint(
  source: string,
  context: string | undefined,
  message: string,
  stack?: string,
) {
  return fingerprintOf([source, context, normalizeMessage(message), topFrame(stack)]);
}

export interface LoggerCall {
  message: string;
  context?: string;
  stack?: string;
  name?: string;
}

/**
 * Аргументи `Logger.error/warn` у Nest: `(message, stack?, context?)`, де замість stack може бути
 * Error, а context додає екземпляр `new Logger('Name')` останнім рядком.
 */
export function parseLoggerCall(message: unknown, params: unknown[]): LoggerCall {
  const rest = [...params];
  let context: string | undefined;
  if (rest.length > 1 && typeof rest[rest.length - 1] === 'string') {
    context = rest.pop() as string;
  } else if (rest.length === 1 && typeof rest[0] === 'string' && !rest[0].includes('\n')) {
    context = rest.pop() as string;
  }

  let stack: string | undefined;
  let name: string | undefined;
  const extra: string[] = [];
  for (const param of rest) {
    if (param instanceof Error) {
      stack = param.stack ?? stack;
      name = param.name;
      extra.push(param.message);
    } else if (typeof param === 'string' && param.includes('\n')) {
      stack = param;
    } else if (typeof param === 'string' && param) {
      extra.push(param);
    }
  }

  let text: string;
  if (message instanceof Error) {
    text = message.message;
    stack = message.stack ?? stack;
    name = message.name;
  } else if (typeof message === 'string') {
    text = message;
  } else {
    try {
      text = JSON.stringify(message);
    } catch {
      text = String(message);
    }
  }
  if (extra.length) text = `${text}: ${extra.join('; ')}`;

  return { message: text, context, stack, name };
}
