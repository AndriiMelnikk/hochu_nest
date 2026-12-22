import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AcceptLanguageResolver, I18nModule, QueryResolver } from 'nestjs-i18n';
import * as path from 'path';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { RATE_LIMIT_OPTIONS } from './common/rate-limit/rate-limit';

import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DatabaseModule } from './database/database.module';

// Configs
import databaseConfig from './config/database.config';
import jwtConfig from './config/jwt.config';
import uploadConfig from './config/upload.config';
import appConfig from './config/app.config';
import novaPoshtaConfig from './config/nova-poshta.config';
import googleConfig from './config/google.config';
import mailConfig from './config/mail.config';
import adminConfig from './config/admin.config';
import telegramConfig from './config/telegram.config';

// Modules
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { RequestsModule } from './modules/requests/requests.module';
import { ProposalsModule } from './modules/proposals/proposals.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { DiscussionsModule } from './modules/discussions/discussions.module';
import { BlogModule } from './modules/blog/blog.module';
import { ReportsModule } from './modules/reports/reports.module';
import { AchievementsModule } from './modules/achievements/achievements.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { UploadModule } from './modules/upload/upload.module';
import { AdminModule } from './modules/admin/admin.module';
import { XpModule } from './modules/xp/xp.module';
import { CategoriesModule } from './modules/categories/categories.module';
import { LocationsModule } from './modules/locations/locations.module';
import { MailModule } from './modules/mail/mail.module';
import { ContactModule } from './modules/contact/contact.module';
import { TelegramModule } from './modules/telegram/telegram.module';
import { LogsModule } from './modules/logs/logs.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [
        databaseConfig,
        jwtConfig,
        uploadConfig,
        appConfig,
        novaPoshtaConfig,
        mailConfig,
        googleConfig,
        adminConfig,
        telegramConfig,
      ],
      envFilePath: process.env.NODE_ENV ? `.env.${process.env.NODE_ENV}` : '.env',
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot(RATE_LIMIT_OPTIONS),
    I18nModule.forRoot({
      fallbackLanguage: 'uk',
      loaderOptions: {
        path: path.join(__dirname, '/i18n/'),
        watch: true,
      },
      resolvers: [{ use: QueryResolver, options: ['lang'] }, AcceptLanguageResolver],
    }),
    DatabaseModule,
    LogsModule,
    AuthModule,
    MailModule,
    ContactModule,
    UsersModule,
    XpModule,
    AchievementsModule,
    RequestsModule,
    ProposalsModule,
    ReviewsModule,
    // MessagesModule (чат) вимкнено: інтерфейс його не використовує, а відкритий API дозволяв
    // писати будь-кому без обмежень. Перед увімкненням: ліміти, валідація подій сокета,
    // перевірка зв'язку між співрозмовниками (спільний запит/пропозиція).
    DiscussionsModule,
    BlogModule,
    ReportsModule,
    NotificationsModule,
    TelegramModule,
    CategoriesModule,
    LocationsModule,
    UploadModule,
    AdminModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
