import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { RequestLog, RequestLogDocument } from '../../database/schemas/request-log.schema';
import { ErrorLog, ErrorLogDocument } from '../../database/schemas/error-log.schema';
import {
  SecurityEvent,
  SecurityEventDocument,
} from '../../database/schemas/security-event.schema';
import { redactSecrets } from './log-utils';

type Entry<T> = Omit<T, '_id'>;
type Kind = 'request' | 'error' | 'security';

const FLUSH_INTERVAL_MS = 3_000;
const BATCH_SIZE = 200;
/** Якщо база недоступна, черга не росте безмежно: зайві записи відкидаються. */
const MAX_QUEUE = 5_000;

/**
 * Пише журнали в MongoDB пачками у фоні: запит користувача не чекає на запис логу,
 * а помилка запису не ламає відповідь. Свої збої пише лише в stderr (не через Logger),
 * інакше помилка запису породжувала б новий запис.
 */
@Injectable()
export class LogWriterService implements OnModuleInit, OnModuleDestroy {
  private readonly queues: Record<Kind, object[]> = { request: [], error: [], security: [] };
  private timer?: NodeJS.Timeout;
  private flushing: Promise<void> | null = null;
  private dropped = 0;

  constructor(
    @InjectModel(RequestLog.name) private readonly requests: Model<RequestLogDocument>,
    @InjectModel(ErrorLog.name) private readonly errors: Model<ErrorLogDocument>,
    @InjectModel(SecurityEvent.name) private readonly security: Model<SecurityEventDocument>,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  request(entry: Entry<RequestLog>) {
    this.push('request', entry);
  }

  error(entry: Entry<ErrorLog>) {
    this.push('error', entry);
  }

  securityEvent(entry: Entry<SecurityEvent>) {
    this.push('security', entry);
  }

  /** Записи, відкинуті через переповнену чергу (для діагностики). */
  get droppedCount() {
    return this.dropped;
  }

  private push(kind: Kind, entry: object) {
    const queue = this.queues[kind];
    if (queue.length >= MAX_QUEUE) {
      this.dropped++;
      return;
    }
    queue.push(stripEmpty(entry));
    if (queue.length >= BATCH_SIZE) void this.flush();
  }

  flush(): Promise<void> {
    if (!this.flushing) {
      this.flushing = this.drain().finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }

  private async drain() {
    const targets: [Kind, Model<any>][] = [
      ['request', this.requests],
      ['error', this.errors],
      ['security', this.security],
    ];
    for (const [kind, model] of targets) {
      const queue = this.queues[kind];
      while (queue.length) {
        const batch = queue.splice(0, BATCH_SIZE);
        try {
          await model.insertMany(batch, { ordered: false, lean: true });
        } catch (error) {
          process.stderr.write(
            `[LogWriter] failed to write ${batch.length} ${kind} log(s): ${(error as Error).message}\n`,
          );
          break;
        }
      }
    }
  }
}

/** Поля з текстом помилок, де можуть опинитися токени чи паролі. */
const FREE_TEXT = new Set(['message', 'stack', 'errorMessage', 'reason']);

/** Порожні поля не зберігаємо (менше місця, простіші документи); секрети маскуємо. */
function stripEmpty(entry: object): object {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = FREE_TEXT.has(key) && typeof value === 'string' ? redactSecrets(value) : value;
  }
  return out;
}
