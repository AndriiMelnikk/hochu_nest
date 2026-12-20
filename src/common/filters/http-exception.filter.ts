import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

interface MulterLikeError extends Error {
  code?: string;
  field?: string;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let code = 'INTERNAL_SERVER_ERROR';
    let details: any = null;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (typeof exceptionResponse === 'object') {
        const responseObj = exceptionResponse as any;
        message = responseObj.message || exception.message;
        code = responseObj.code || exception.name;
        details = responseObj.details || null;
      }
    } else if (this.isMulterError(exception)) {
      status = HttpStatus.BAD_REQUEST;
      code = exception.code || 'MULTER_ERROR';

      if (exception.code === 'LIMIT_FILE_SIZE') {
        message = 'File is too large';
      } else if (exception.code === 'LIMIT_UNEXPECTED_FILE') {
        message = 'Unexpected file field. Use form field name "file"';
      } else {
        message = exception.message;
      }

      details = { field: exception.field };
    }

    const errorResponse: {
      error: {
        message: string;
        code: string;
        details?: any;
        requestId?: string;
      };
    } = {
      error: {
        message,
        code,
      },
    };

    if (details) {
      errorResponse.error.details = details;
    }

    const isServerError = status >= HttpStatus.INTERNAL_SERVER_ERROR;
    const requestId = response.locals?.requestId as string | undefined;
    // Для журналу запитів (RequestLoggingMiddleware): стек потрібен лише для 5xx
    if (response.locals) {
      // Неочікувана помилка (не HttpException): клієнт бачить загальне повідомлення, а текст
      // помилки (з іменами колекцій, ключами, шматками токенів) лишається лише в журналі
      const unexpected = !(exception instanceof HttpException) && !this.isMulterError(exception);
      response.locals.logError = {
        code: unexpected && exception instanceof Error ? exception.name : code,
        message: unexpected
          ? exception instanceof Error
            ? exception.message
            : String(exception)
          : Array.isArray(message)
            ? (message as string[]).join('; ')
            : String(message),
        name: exception instanceof Error ? exception.name : undefined,
        stack: isServerError && exception instanceof Error ? exception.stack : undefined,
      };
    }

    if (isServerError) {
      // Код, за яким користувач може повідомити про збій, а адмін — знайти його в журналі
      if (requestId) errorResponse.error.requestId = requestId;
      this.logger.error(
        `${request.method} ${request.url} - ${status} - ${exception instanceof Error ? exception.message : message}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    response.status(status).json(errorResponse);
  }

  private isMulterError(exception: unknown): exception is MulterLikeError {
    return (
      exception instanceof Error &&
      exception.name === 'MulterError' &&
      'code' in exception &&
      typeof (exception as MulterLikeError).code === 'string'
    );
  }
}
