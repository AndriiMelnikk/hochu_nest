import { ConsoleLogger } from '@nestjs/common';
import type { LogWriterService } from './log-writer.service';
import { errorFingerprint, parseLoggerCall, truncate } from './log-utils';

/**
 * Помилки запитів записує RequestLoggingMiddleware разом з усім контекстом запиту,
 * тому їхній вивід у консоль тут не дублюється в журналі.
 */
const SKIP_CONTEXTS = new Set(['HttpExceptionFilter']);

/**
 * Звичайний консольний логер Nest, який додатково зберігає `error` і `warn` у `error_logs`.
 * Так у журнал потрапляють збої поза HTTP-запитами: черга сповіщень, Telegram, пошта, крон.
 */
export class AppLogger extends ConsoleLogger {
  private writer?: LogWriterService;

  attach(writer: LogWriterService) {
    this.writer = writer;
  }

  error(message: unknown, ...optionalParams: unknown[]) {
    super.error(message, ...optionalParams);
    this.capture('error', message, optionalParams);
  }

  warn(message: unknown, ...optionalParams: unknown[]) {
    super.warn(message, ...optionalParams);
    this.capture('warn', message, optionalParams);
  }

  private capture(level: 'error' | 'warn', message: unknown, params: unknown[]) {
    if (!this.writer) return;
    try {
      const call = parseLoggerCall(message, params);
      const context = call.context ?? this.context;
      if (context && SKIP_CONTEXTS.has(context)) return;
      this.writer.error({
        ts: new Date(),
        source: 'app',
        level,
        fingerprint: errorFingerprint('app', context, call.message, call.stack),
        message: truncate(call.message, 1000) ?? '(empty)',
        name: call.name,
        stack: truncate(call.stack, 8000),
        context,
      });
    } catch {
      // Журнал не повинен ламати сам логер
    }
  }
}
