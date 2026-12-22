import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, IsEmail, IsUrl, MaxLength } from 'class-validator';

export class UpdateContactsDto {
  @ApiProperty({ required: false, example: '+380123456789' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  phone?: string;

  @ApiProperty({ required: false, example: 'user@example.com' })
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @ApiProperty({ required: false, example: '@username' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  telegram?: string;

  @ApiProperty({ required: false, example: '+380123456789' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  viber?: string;

  @ApiProperty({ required: false, example: '+380123456789' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  whatsapp?: string;

  @ApiProperty({ required: false, example: 'username' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  instagram?: string;

  @ApiProperty({ required: false, example: 'https://facebook.com/username' })
  @IsOptional()
  @IsUrl()
  @MaxLength(255)
  facebook?: string;

  @ApiProperty({ required: false, example: 'https://example.com' })
  @IsOptional()
  @IsUrl()
  @MaxLength(255)
  website?: string;
}
