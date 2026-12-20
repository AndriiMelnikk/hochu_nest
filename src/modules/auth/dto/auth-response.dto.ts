import { ApiProperty } from '@nestjs/swagger';
import type { OwnAccountView } from '../../../common/utils/account-view.util';

export class ProfileSummaryDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ required: false })
  lastName?: string;

  @ApiProperty({ enum: ['buyer', 'seller'] })
  type: string;

  @ApiProperty()
  rating: number;

  @ApiProperty()
  xp: number;

  @ApiProperty()
  completedDeals: number;
}

export class AuthResponseDto {
  @ApiProperty({ description: 'JWT access token' })
  access_token: string;

  @ApiProperty({ description: 'JWT refresh token' })
  refresh_token: string;

  @ApiProperty({ type: Object, description: 'Account information' })
  account: OwnAccountView;

  @ApiProperty({ type: [ProfileSummaryDto], description: 'List of profiles (buyer, seller)' })
  profiles: ProfileSummaryDto[];

  @ApiProperty({ description: 'Currently active profile ID' })
  currentProfileId: string;
}
