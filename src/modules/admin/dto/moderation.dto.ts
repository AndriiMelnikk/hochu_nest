import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';

export const MODERATION_STATUS_FILTERS = ['pending', 'active', 'rejected', 'all'] as const;
export type ModerationStatusFilter = (typeof MODERATION_STATUS_FILTERS)[number];

export const REJECTION_REASON_MIN = 5;
export const REJECTION_REASON_MAX = 500;
export const BULK_MAX_IDS = 50;

export class ListModerationRequestsDto {
  @IsOptional()
  @IsIn(MODERATION_STATUS_FILTERS)
  status?: ModerationStatusFilter;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  pageSize?: number;
}

export class RejectRequestDto {
  @IsString()
  @MinLength(REJECTION_REASON_MIN)
  @MaxLength(REJECTION_REASON_MAX)
  reason: string;
}

export class BulkModerationDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BULK_MAX_IDS)
  @IsMongoId({ each: true })
  ids: string[];

  @IsIn(['approve', 'reject'])
  action: 'approve' | 'reject';

  @ValidateIf((o: BulkModerationDto) => o.action === 'reject')
  @IsString()
  @MinLength(REJECTION_REASON_MIN)
  @MaxLength(REJECTION_REASON_MAX)
  reason?: string;
}

class PagedQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  pageSize?: number;
}

export const PROPOSAL_VISIBILITY_FILTERS = ['visible', 'hidden', 'all'] as const;
export type ProposalVisibilityFilter = (typeof PROPOSAL_VISIBILITY_FILTERS)[number];

export class ListModerationProposalsDto extends PagedQueryDto {
  @IsOptional()
  @IsIn(PROPOSAL_VISIBILITY_FILTERS)
  status?: ProposalVisibilityFilter;
}

export const USER_FILTERS = ['all', 'reported', 'blocked'] as const;
export type UserFilter = (typeof USER_FILTERS)[number];

export class ListModerationUsersDto extends PagedQueryDto {
  @IsOptional()
  @IsIn(USER_FILTERS)
  filter?: UserFilter;
}

export const BLOCK_DURATIONS = ['24h', '7d', '30d', 'permanent'] as const;
export type BlockDuration = (typeof BLOCK_DURATIONS)[number];

export class BlockUserDto {
  @IsIn(BLOCK_DURATIONS)
  duration: BlockDuration;

  @IsString()
  @MinLength(REJECTION_REASON_MIN)
  @MaxLength(REJECTION_REASON_MAX)
  reason: string;
}

export const REPORT_STATUS_FILTERS = ['pending', 'resolved', 'rejected', 'all'] as const;
export type ReportStatusFilter = (typeof REPORT_STATUS_FILTERS)[number];
export const REPORT_TARGET_FILTERS = ['request', 'proposal', 'user', 'discussion', 'all'] as const;
export type ReportTargetFilter = (typeof REPORT_TARGET_FILTERS)[number];

export class ListReportsDto extends PagedQueryDto {
  @IsOptional()
  @IsIn(REPORT_STATUS_FILTERS)
  status?: ReportStatusFilter;

  @IsOptional()
  @IsIn(REPORT_TARGET_FILTERS)
  targetType?: ReportTargetFilter;
}

export class ResolveReportDto {
  @IsIn(['resolved', 'rejected'])
  status: 'resolved' | 'rejected';

  @IsOptional()
  @IsString()
  @MaxLength(REJECTION_REASON_MAX)
  note?: string;
}

export function normalizePaging(dto: { page?: number; pageSize?: number }) {
  const page = Math.max(1, Math.floor(dto.page || 1));
  const pageSize = Math.min(100, Math.max(1, Math.floor(dto.pageSize || 20)));
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
