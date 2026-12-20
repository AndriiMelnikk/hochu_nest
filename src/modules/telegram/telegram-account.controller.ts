import { Controller, Delete, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { HOUR, RateLimit } from '../../common/rate-limit/rate-limit';
import { TelegramLinkService } from './telegram-link.service';

@ApiTags('Users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('users/me/telegram')
export class TelegramAccountController {
  constructor(private readonly links: TelegramLinkService) {}

  @Get()
  @ApiOperation({ summary: 'Telegram notifications link status' })
  status(@CurrentUser() user: { id: string }) {
    return this.links.getStatus(user.id);
  }

  @Post('link-token')
  @RateLimit({ ip: { limit: 20, ttl: HOUR } })
  @ApiOperation({ summary: 'One-time link to connect the Telegram bot' })
  createLinkToken(@CurrentUser() user: { id: string }) {
    return this.links.createLinkToken(user.id);
  }

  @Delete()
  @ApiOperation({ summary: 'Disconnect Telegram notifications' })
  unlink(@CurrentUser() user: { id: string }) {
    return this.links.unlink(user.id);
  }
}
