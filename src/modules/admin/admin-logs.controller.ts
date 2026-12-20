import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard } from './guards/admin.guard';
import { RequirePermission } from './decorators/require-permission.decorator';
import { AdminLogsService } from './admin-logs.service';
import {
  ActorLogsDto,
  ErrorOccurrencesDto,
  ListErrorGroupsDto,
  ListRequestLogsDto,
  ListSecurityEventsDto,
  LogRangeDto,
} from './dto/logs.dto';

/** Розділ «Логи»: запити до API, помилки, події безпеки. Містить IP та email — лише з правом `logs.view`. */
@ApiTags('Admin')
@Controller('admin/logs')
@UseGuards(AdminGuard)
@RequirePermission('logs.view')
@ApiBearerAuth()
export class AdminLogsController {
  constructor(private readonly logs: AdminLogsService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Traffic, errors and suspicious activity for a period' })
  overview(@Query() dto: LogRangeDto) {
    return this.logs.overview(dto.range);
  }

  @Get('requests')
  @ApiOperation({ summary: 'API requests with filters' })
  requests(@Query() dto: ListRequestLogsDto) {
    return this.logs.listRequests(dto);
  }

  @Get('errors')
  @ApiOperation({ summary: 'Errors grouped by fingerprint' })
  errors(@Query() dto: ListErrorGroupsDto) {
    return this.logs.errorGroups(dto);
  }

  @Get('errors/:fingerprint')
  @ApiOperation({ summary: 'Occurrences of one error' })
  errorOccurrences(@Param('fingerprint') fingerprint: string, @Query() dto: ErrorOccurrencesDto) {
    return this.logs.errorOccurrences(fingerprint, dto);
  }

  @Get('security')
  @ApiOperation({ summary: 'Security events: logins, rate limits, forged tokens' })
  security(@Query() dto: ListSecurityEventsDto) {
    return this.logs.listSecurity(dto);
  }

  @Get('actor')
  @ApiOperation({ summary: 'Activity of one IP address or one account' })
  actor(@Query() dto: ActorLogsDto) {
    return this.logs.actor(dto);
  }
}
