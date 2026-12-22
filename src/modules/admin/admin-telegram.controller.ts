import { Controller, Delete, Get, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { HOUR, RateLimit } from '../../common/rate-limit/rate-limit';
import { TelegramLinkService } from '../telegram/telegram-link.service';
import { AnyStaff } from './decorators/require-permission.decorator';
import { AdminGuard, type AdminRequest } from './guards/admin.guard';

/** Підключення бота для персоналу: сюди надходять запити, що чекають на модерацію. */
@ApiTags('Admin')
@ApiBearerAuth()
@UseGuards(AdminGuard)
@AnyStaff()
@Controller('admin/telegram')
export class AdminTelegramController {
  constructor(private readonly links: TelegramLinkService) {}

  @Get()
  @ApiOperation({ summary: 'Staff Telegram link status' })
  status(@Req() req: AdminRequest) {
    return this.links.getAdminStatus(req.admin!.id);
  }

  @Post('link-token')
  @RateLimit({ ip: { limit: 20, ttl: HOUR } })
  @ApiOperation({ summary: 'One-time link to connect the bot to a staff account' })
  createLinkToken(@Req() req: AdminRequest) {
    return this.links.createAdminLinkToken(req.admin!.id);
  }

  @Delete()
  @ApiOperation({ summary: 'Disconnect staff Telegram notifications' })
  unlink(@Req() req: AdminRequest) {
    return this.links.unlinkAdmin(req.admin!.id);
  }
}
