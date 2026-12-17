import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminGuard, type AdminRequest } from './guards/admin.guard';
import { RequirePermission } from './decorators/require-permission.decorator';
import { ParseObjectIdPipe } from '../../common/pipes/parse-objectid.pipe';
import { AdminProposalsService } from './admin-proposals.service';
import { AdminUsersService } from './admin-users.service';
import { AdminReportsService } from './admin-reports.service';
import {
  BlockUserDto,
  ListModerationProposalsDto,
  ListModerationUsersDto,
  ListReportsDto,
  RejectRequestDto,
  ResolveReportDto,
} from './dto/moderation.dto';

@ApiTags('Admin')
@Controller('admin/proposals')
@UseGuards(AdminGuard)
@RequirePermission('moderation.proposals')
@ApiBearerAuth()
export class AdminProposalsController {
  constructor(private readonly proposals: AdminProposalsService) {}

  @Get()
  @ApiOperation({ summary: 'List proposals (visible / hidden by moderation)' })
  list(@Query() dto: ListModerationProposalsDto) {
    return this.proposals.list(dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Proposal with moderation log' })
  get(@Param('id', ParseObjectIdPipe) id: string) {
    return this.proposals.get(id);
  }

  @Post(':id/hide')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hide proposal with a reason' })
  hide(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() body: RejectRequestDto,
    @Req() req: AdminRequest,
  ) {
    return this.proposals.hide(id, body.reason, req.admin!.login);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @ApiOperation({ summary: 'Restore hidden proposal' })
  restore(@Param('id', ParseObjectIdPipe) id: string, @Req() req: AdminRequest) {
    return this.proposals.restore(id, req.admin!.login);
  }
}

@ApiTags('Admin')
@Controller('admin/users')
@UseGuards(AdminGuard)
@RequirePermission('users.block')
@ApiBearerAuth()
export class AdminUsersController {
  constructor(private readonly users: AdminUsersService) {}

  @Get()
  @ApiOperation({ summary: 'List site users with block status and open reports' })
  list(@Query() dto: ListModerationUsersDto) {
    return this.users.list(dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'User details with profiles and recent activity' })
  get(@Param('id', ParseObjectIdPipe) id: string) {
    return this.users.get(id);
  }

  @Post(':id/block')
  @HttpCode(200)
  @ApiOperation({ summary: 'Block all profiles of an account' })
  block(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() body: BlockUserDto,
    @Req() req: AdminRequest,
  ) {
    return this.users.block(id, body.duration, body.reason, req.admin!.login);
  }

  @Post(':id/unblock')
  @HttpCode(200)
  @ApiOperation({ summary: 'Unblock account' })
  unblock(@Param('id', ParseObjectIdPipe) id: string) {
    return this.users.unblock(id);
  }
}

@ApiTags('Admin')
@Controller('admin/reports')
@UseGuards(AdminGuard)
@RequirePermission('moderation.reports')
@ApiBearerAuth()
export class AdminReportsController {
  constructor(private readonly reports: AdminReportsService) {}

  @Get()
  @ApiOperation({ summary: 'List reports with their targets' })
  list(@Query() dto: ListReportsDto) {
    return this.reports.list(dto);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Resolve or reject a report' })
  resolve(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() body: ResolveReportDto,
    @Req() req: AdminRequest,
  ) {
    return this.reports.resolve(id, body.status, body.note, req.admin!.login);
  }

  @Post(':id/reopen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Return a report to the queue' })
  reopen(@Param('id', ParseObjectIdPipe) id: string) {
    return this.reports.reopen(id);
  }
}
