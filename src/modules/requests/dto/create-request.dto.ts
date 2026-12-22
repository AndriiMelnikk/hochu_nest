import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ItemCondition } from '../../../database/schemas/request.schema';

export class CreateRequestDto {
  @ApiProperty({ example: 'Need website design', description: 'Request title' })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(255)
  title: string;

  @ApiProperty({
    example: 'I need a modern website design for my business',
    description: 'Request description',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(10)
  @MaxLength(5000)
  description: string;

  @ApiProperty({ example: 'Design', description: 'Category' })
  @IsMongoId()
  @IsNotEmpty()
  category: string;

  @ApiProperty({ example: 1000, description: 'Minimum budget', required: false })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100000000)
  budgetMin?: number;

  @ApiProperty({ example: 5000, description: 'Maximum budget' })
  @IsNumber()
  @Min(0)
  @Max(100000000)
  budgetMax: number;

  @ApiProperty({ example: 'Kyiv', description: 'Location', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;

  @ApiProperty({
    example: 1,
    description: 'Urgency level (1-4)',
  })
  @IsNumber()
  @Min(1)
  @Max(4)
  @IsNotEmpty()
  urgency: number;

  @ApiProperty({
    example: 'new',
    description: 'Item condition',
    enum: ItemCondition,
  })
  @IsEnum(ItemCondition)
  @IsNotEmpty()
  itemCondition: ItemCondition;

  @ApiProperty({
    example: ['https://example.com/image1.jpg'],
    description: 'Image URLs',
    required: false,
  })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(5)
  images?: string[];
}
