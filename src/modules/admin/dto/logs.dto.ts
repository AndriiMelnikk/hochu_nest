import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ERROR_SOURCES,
  type ErrorSource,
  SECURITY_EVENT_TYPES,
  type SecurityEventType,
} from '../../logs/logs.constants';

export const LOG_RANGES = ['1h', '24h', '7d', '14d', '30d', '90d'] as const;
export type LogRange = (typeof LOG_RANGES)[number];

const IP_PATTERN = /^[0-9a-fA-F:.]{2,45}$/;

export class LogRangeDto {
  @IsOptional()
  @IsIn(LOG_RANGES)
  range?: LogRange;
}

class PagedLogsDto extends LogRangeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ListRequestLogsDto extends PagedLogsDto {
  @IsOptional()
  @Matches(IP_PATTERN)
  ip?: string;

  @IsOptional()
  @IsMongoId()
  accountId?: string;

  /** Клас (`4xx`) або точний код (`429`). */
  @IsOptional()
  @Matches(/^([1-5]xx|[1-5]\d\d)$/)
  status?: string;

  @IsOptional()
  @IsIn(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
  method?: string;

  @IsOptional()
  @IsIn(['web', 'server', 'bot', 'tool'])
  kind?: string;

  /** Частина шляху або маршруту. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minMs?: number;
}

export class ListErrorGroupsDto extends LogRangeDto {
  @IsOptional()
  @IsIn(ERROR_SOURCES)
  source?: ErrorSource;

  @IsOptional()
  @IsIn(['error', 'warn'])
  level?: 'error' | 'warn';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class ErrorOccurrencesDto extends PagedLogsDto {}

export class ListSecurityEventsDto extends PagedLogsDto {
  @IsOptional()
  @IsIn(SECURITY_EVENT_TYPES)
  type?: SecurityEventType;

  @IsOptional()
  @Matches(IP_PATTERN)
  ip?: string;

  /** Email або логін адмінки. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;
}

export class ActorLogsDto extends LogRangeDto {
  @IsOptional()
  @Matches(IP_PATTERN)
  ip?: string;

  @IsOptional()
  @IsMongoId()
  accountId?: string;
}
