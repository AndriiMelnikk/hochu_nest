import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RequestLog, RequestLogSchema } from '../../database/schemas/request-log.schema';
import { ErrorLog, ErrorLogSchema } from '../../database/schemas/error-log.schema';
import {
  SecurityEvent,
  SecurityEventSchema,
} from '../../database/schemas/security-event.schema';
import { LogWriterService } from './log-writer.service';
import { RequestIdentityService } from './request-identity.service';
import { RequestLoggingMiddleware } from './request-logging.middleware';
import { ClientErrorsController } from './client-errors.controller';

export const LOG_MODELS = MongooseModule.forFeature([
  { name: RequestLog.name, schema: RequestLogSchema },
  { name: ErrorLog.name, schema: ErrorLogSchema },
  { name: SecurityEvent.name, schema: SecurityEventSchema },
]);

/** Журнали запитів, помилок і подій безпеки; перегляд — в адмінці (AdminLogsController). */
@Global()
@Module({
  imports: [LOG_MODELS],
  controllers: [ClientErrorsController],
  providers: [LogWriterService, RequestIdentityService, RequestLoggingMiddleware],
  exports: [LogWriterService, RequestLoggingMiddleware, LOG_MODELS],
})
export class LogsModule {}
