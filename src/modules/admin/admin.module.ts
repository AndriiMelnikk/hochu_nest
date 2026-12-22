import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule } from '@nestjs/config';
import adminConfig from '../../config/admin.config';
import gaConfig from '../../config/ga.config';
import { AdminController } from './admin.controller';
import { AdminAuthController } from './admin-auth.controller';
import { AdminAuthService } from './admin-auth.service';
import { AdminStaffController } from './admin-staff.controller';
import { AdminStaffService } from './admin-staff.service';
import { AdminBootstrapService } from './admin-bootstrap.service';
import { AdminUser, AdminUserSchema } from '../../database/schemas/admin-user.schema';
import { AdminRoleEntity, AdminRoleSchema } from '../../database/schemas/admin-role.schema';
import { AdminRolesService } from './admin-roles.service';
import { AdminRolesController } from './admin-roles.controller';
import {
  AdminProposalsController,
  AdminReportsController,
  AdminUsersController,
} from './admin-moderation.controller';
import { AdminProposalsService } from './admin-proposals.service';
import { AdminUsersService } from './admin-users.service';
import { AdminReportsService } from './admin-reports.service';
import { AdminGuard } from './guards/admin.guard';
import { AdminService } from './admin.service';
import { AdminTrafficService } from './admin-traffic.service';
import { AdminProductAnalyticsService } from './admin-product-analytics.service';
import { AdminLogsController } from './admin-logs.controller';
import { AdminLogsService } from './admin-logs.service';
import { Account, AccountSchema } from '../../database/schemas/account.schema';
import { Profile, ProfileSchema } from '../../database/schemas/profile.schema';
import { Request, RequestSchema } from '../../database/schemas/request.schema';
import { Proposal, ProposalSchema } from '../../database/schemas/proposal.schema';
import { Report, ReportSchema } from '../../database/schemas/report.schema';
import { Category, CategorySchema } from '../../database/schemas/category.schema';
import { NotificationsModule } from '../notifications/notifications.module';
import { RequestsModule } from '../requests/requests.module';
import { TelegramModule } from '../telegram/telegram.module';
import { AdminTelegramController } from './admin-telegram.controller';

@Module({
  imports: [
    ConfigModule.forFeature(adminConfig),
    ConfigModule.forFeature(gaConfig),
    JwtModule.register({}),
    MongooseModule.forFeature([
      { name: AdminUser.name, schema: AdminUserSchema },
      { name: AdminRoleEntity.name, schema: AdminRoleSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Profile.name, schema: ProfileSchema },
      { name: Request.name, schema: RequestSchema },
      { name: Proposal.name, schema: ProposalSchema },
      { name: Report.name, schema: ReportSchema },
      { name: Category.name, schema: CategorySchema },
    ]),
    NotificationsModule,
    RequestsModule,
    TelegramModule,
  ],
  controllers: [
    AdminController,
    AdminAuthController,
    AdminStaffController,
    AdminRolesController,
    AdminProposalsController,
    AdminUsersController,
    AdminReportsController,
    AdminLogsController,
    AdminTelegramController,
  ],
  providers: [
    AdminService,
    AdminAuthService,
    AdminStaffService,
    AdminBootstrapService,
    AdminGuard,
    AdminTrafficService,
    AdminProductAnalyticsService,
    AdminRolesService,
    AdminProposalsService,
    AdminUsersService,
    AdminReportsService,
    AdminLogsService,
  ],
  exports: [AdminService],
})
export class AdminModule {}
