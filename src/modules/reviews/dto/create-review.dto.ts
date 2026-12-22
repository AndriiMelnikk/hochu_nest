import { ApiProperty } from '@nestjs/swagger';
import { IsMongoId, IsString, IsNumber, Min, Max, IsOptional, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';

export class CreateReviewDto {
  @ApiProperty({
    example: '507f1f77bcf86cd799439011',
    description: 'Target profile ID (being reviewed)',
  })
  @IsMongoId()
  targetProfileId: string;

  @ApiProperty({ example: '507f1f77bcf86cd799439012', description: 'Request ID', required: false })
  @IsMongoId()
  @IsOptional()
  requestId?: string;

  @ApiProperty({ example: '507f1f77bcf86cd799439013', description: 'Proposal ID', required: false })
  @IsMongoId()
  @IsOptional()
  proposalId?: string;

  @ApiProperty({ example: 5, description: 'Rating (1-5)' })
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(5)
  rating: number;

  @ApiProperty({ example: 'Great work!', description: 'Review comment', required: false })
  @IsString()
  @IsOptional()
  @MaxLength(1000)
  comment?: string;
}
