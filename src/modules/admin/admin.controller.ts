import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  Query,
  Req,
  DefaultValuePipe,
  ParseEnumPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { AdminService } from './admin.service';
import { AdminTrafficService, type TrafficRange } from './admin-traffic.service';
import { AdminProductAnalyticsService, type ProductRange } from './admin-product-analytics.service';
import { AdminGuard, type AdminRequest } from './guards/admin.guard';
import {
  BulkModerationDto,
  ListModerationRequestsDto,
  RejectRequestDto,
} from './dto/moderation.dto';
import { RequirePermission } from './decorators/require-permission.decorator';
import { ParseObjectIdPipe } from '../../common/pipes/parse-objectid.pipe';

@ApiTags('Admin')
@Controller('admin')
@UseGuards(AdminGuard)
@ApiBearerAuth()
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly trafficService: AdminTrafficService,
    private readonly productAnalytics: AdminProductAnalyticsService,
  ) {}

  @Get('analytics')
  @RequirePermission('analytics.view')
  @ApiOperation({ summary: 'Product analytics: users, requests, proposals, categories' })
  @ApiResponse({ status: 200, description: 'Analytics data' })
  async getAnalytics(
    @Query('range', new DefaultValuePipe('30d'), new ParseEnumPipe(['7d', '30d', '90d']))
    range: ProductRange,
  ) {
    return this.productAnalytics.get(range);
  }

  @Get('analytics/traffic')
  @RequirePermission('analytics.traffic')
  @ApiOperation({ summary: 'Website traffic from Google Analytics 4' })
  async getTraffic(
    @Query('range', new DefaultValuePipe('30d'), new ParseEnumPipe(['7d', '30d', '90d']))
    range: TrafficRange,
  ) {
    return this.trafficService.getTraffic(range);
  }

  @Get('requests')
  @RequirePermission('moderation.requests')
  @ApiOperation({ summary: 'List requests for moderation (queue / history)' })
  async listRequests(@Query() dto: ListModerationRequestsDto) {
    return this.adminService.listModerationRequests(dto);
  }

  @Post('requests/bulk')
  @RequirePermission('moderation.requests')
  @ApiOperation({ summary: 'Bulk approve/reject requests' })
  async bulkModerate(@Body() dto: BulkModerationDto, @Req() req: AdminRequest) {
    return this.adminService.bulkModerate(dto, req.admin?.login);
  }

  @Get('requests/:id')
  @RequirePermission('moderation.requests')
  @ApiOperation({ summary: 'Get request with moderation log' })
  async getRequest(@Param('id', ParseObjectIdPipe) id: string) {
    return this.adminService.getModerationRequest(id);
  }

  @Post('requests/:id/approve')
  @RequirePermission('moderation.requests')
  @ApiOperation({ summary: 'Approve request' })
  async approveRequest(@Param('id', ParseObjectIdPipe) id: string, @Req() req: AdminRequest) {
    return this.adminService.approveRequest(id, req.admin?.login);
  }

  @Post('requests/:id/reject')
  @RequirePermission('moderation.requests')
  @ApiOperation({ summary: 'Reject request with a reason' })
  async rejectRequest(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() body: RejectRequestDto,
    @Req() req: AdminRequest,
  ) {
    return this.adminService.rejectRequest(id, body.reason, req.admin?.login);
  }
}
