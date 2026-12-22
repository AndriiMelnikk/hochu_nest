import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { getAllowedOrigins, getCorsOptions } from './config/cors.origins';
import { AppLogger } from './modules/logs/app-logger';
import { LogWriterService } from './modules/logs/log-writer.service';
import { RequestLoggingMiddleware } from './modules/logs/request-logging.middleware';

async function bootstrap() {
  // Без bufferLogs: якщо база недоступна під час старту, повідомлення мають одразу бути в консолі
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Далі консольний логер, що ще й зберігає помилки та попередження в error_logs
  const logger = new AppLogger();
  app.useLogger(logger);
  logger.attach(app.get(LogWriterService));

  // API стоїть за nginx на тій самій машині: справжня адреса клієнта — у X-Forwarded-For
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  // API віддає лише JSON: забороняємо браузеру вгадувати тип і вбудовувати відповіді у фрейми
  app.use(
    (_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      next();
    },
  );

  // Журнал запитів: до всіх маршрутів, щоб бачити й 404 від сканерів
  const requestLogging = app.get(RequestLoggingMiddleware);
  app.use(requestLogging.use.bind(requestLogging));

  // Global prefix
  app.setGlobalPrefix('api');

  app.enableCors(getCorsOptions());
  app.enableShutdownHooks();

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // Global exception filter
  app.useGlobalFilters(new HttpExceptionFilter());

  // Swagger documentation (у production вимкнено — вмикається SWAGGER_ENABLED=true)
  const swaggerEnabled =
    process.env.NODE_ENV !== 'production' || process.env.SWAGGER_ENABLED === 'true';
  if (swaggerEnabled) {
    const config = new DocumentBuilder()
      .setTitle('shukayu API')
      .setDescription('API documentation for shukayu marketplace')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = process.env.PORT || 8080;
  // HOST: на VPS слухаємо лише 127.0.0.1 (назовні віддає nginx)
  await app.listen(port, process.env.HOST || '0.0.0.0');

  Logger.log(`
╔═══════════════════════════════════════════════════╗
║                                                   ║
║          shukayu API Server                         ║
║                                                   ║
║  Server running on: http://localhost:${port}         ║
║  Environment: ${process.env.NODE_ENV || 'development'}                         ║
║                                                   ║
╚═══════════════════════════════════════════════════╝
  `);
  if (swaggerEnabled) Logger.log(`Swagger documentation: http://localhost:${port}/api/docs`);
  Logger.log(`CORS allowed origins: ${getAllowedOrigins().join(', ')}`);
}

bootstrap();
