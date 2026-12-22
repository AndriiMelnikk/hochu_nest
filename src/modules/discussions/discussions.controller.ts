import { Controller, Get, Post, Body, Param, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { DiscussionsService } from './discussions.service';
import { CreateDiscussionDto } from './dto/create-discussion.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ParseObjectIdPipe } from '../../common/pipes/parse-objectid.pipe';
import { MINUTE, RateLimit } from '../../common/rate-limit/rate-limit';

@ApiTags('Discussions')
@Controller()
export class DiscussionsController {
  constructor(private readonly discussionsService: DiscussionsService) {}

  @RateLimit({ ip: { limit: 30, ttl: 10 * MINUTE } })
  @Post('requests/:requestId/discussions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add comment to request' })
  async createForRequest(
    @Param('requestId', ParseObjectIdPipe) requestId: string,
    @Body() createDiscussionDto: CreateDiscussionDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.discussionsService.createForRequest(requestId, createDiscussionDto, user.id);
  }

  @Get('requests/:requestId/discussions')
  @ApiOperation({ summary: 'Get discussions for request' })
  async findAllForRequest(@Param('requestId', ParseObjectIdPipe) requestId: string) {
    return this.discussionsService.findAllForRequest(requestId);
  }

  @RateLimit({ ip: { limit: 30, ttl: 10 * MINUTE } })
  @Post('proposals/:proposalId/comments')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Add comment to proposal' })
  async createForProposal(
    @Param('proposalId', ParseObjectIdPipe) proposalId: string,
    @Body() createDiscussionDto: CreateDiscussionDto,
    @CurrentUser() user: { id: string },
  ) {
    return this.discussionsService.createForProposal(proposalId, createDiscussionDto, user.id);
  }

  @Get('proposals/:proposalId/comments')
  @ApiOperation({ summary: 'Get comments for proposal' })
  async findAllForProposal(@Param('proposalId', ParseObjectIdPipe) proposalId: string) {
    return this.discussionsService.findAllForProposal(proposalId);
  }
}
