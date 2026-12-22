import { ItemCondition } from '../../../database/schemas/request.schema';
import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateProposalDto {
  @ApiProperty({ example: 8080, description: 'Proposed price' })
  @IsNumber()
  @Min(0)
  @Max(100000000)
  price: number;

  @ApiProperty({ example: 'Professional website design', description: 'Proposal title' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @ApiProperty({
    example: 'I will create a modern, responsive website design',
    description: 'Proposal description',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  description: string;

  @ApiProperty({ example: 1, description: 'Estimated time level' })
  @IsNumber()
  @Min(0)
  @Max(3650)
  @IsNotEmpty()
  estimatedTime: number;

  @ApiProperty({ example: 1, description: 'Warranty level', required: false })
  @IsNumber()
  @Min(0)
  @Max(1200)
  @IsOptional()
  warranty?: number;

  @ApiProperty({ example: 'new', description: 'Item condition', enum: ItemCondition })
  @IsEnum(ItemCondition)
  @IsNotEmpty()
  itemCondition: ItemCondition;

  @ApiProperty({
    example: ['https://example.com/portfolio1.jpg'],
    description: 'Portfolio images',
    required: false,
  })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(5)
  images?: string[];
}
