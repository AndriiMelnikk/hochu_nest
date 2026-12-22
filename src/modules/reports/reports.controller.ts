import { Controller, Post, Body, Param, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ReportsService } from './reports.service';
import { ReportBodyDto } from './dto/create-report.dto';
import { HOUR, RateLimit } from '../../common/rate-limit/rate-limit';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ParseObjectIdPipe } from '../../common/pipes/parse-objectid.pipe';
import { ReportTargetType } from '../../database/schemas/report.schema';

@ApiTags('Reports')
@Controller()
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @RateLimit({ ip: { limit: 10, ttl: HOUR } })
  @Post('requests/:id/report')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Report request' })
  async reportRequest(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() createReportDto: ReportBodyDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.reportsService.create(
      {
        ...createReportDto,
        targetType: 'request' as ReportTargetType,
        targetId: id,
      },
      user.id,
    );
  }

  @RateLimit({ ip: { limit: 10, ttl: HOUR } })
  @Post('proposals/:id/report')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Report proposal' })
  async reportProposal(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() createReportDto: ReportBodyDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.reportsService.create(
      {
        ...createReportDto,
        targetType: 'proposal' as ReportTargetType,
        targetId: id,
      },
      user.id,
    );
  }
}
