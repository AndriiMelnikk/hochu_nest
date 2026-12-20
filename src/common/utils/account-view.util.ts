import { Types } from 'mongoose';
import type { Account } from '../../database/schemas/account.schema';
import type { Profile } from '../../database/schemas/profile.schema';

/**
 * Що з акаунта й профілю можна віддавати клієнту.
 * Лише явний перелік полів: нове поле в схемі не потрапить у відповідь, доки його не додадуть сюди.
 */

/** Акаунт для самого власника. */
export type OwnAccountView = Pick<Account, '_id' | 'email' | 'isAdmin' | 'createdAt' | 'updatedAt'>;

/** Акаунт для будь-кого, зокрема гостя. */
export type PublicAccountView = Pick<Account, '_id' | 'createdAt'>;

export type PublicProfileView = Pick<
  Profile,
  | '_id'
  | 'type'
  | 'name'
  | 'lastName'
  | 'avatar'
  | 'location'
  | 'rating'
  | 'reviewsCount'
  | 'completedDeals'
  | 'xp'
  | 'isVerified'
  | 'memberSince'
> & { accountId: Types.ObjectId };

export function toOwnAccount(account: OwnAccountView): OwnAccountView {
  return {
    _id: account._id,
    email: account.email,
    isAdmin: account.isAdmin,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

export function toPublicAccount(account: PublicAccountView): PublicAccountView {
  return { _id: account._id, createdAt: account.createdAt };
}

export function toPublicProfile(
  profile: Omit<PublicProfileView, 'accountId'>,
  accountId: Types.ObjectId,
): PublicProfileView {
  return {
    _id: profile._id,
    accountId,
    type: profile.type,
    name: profile.name,
    lastName: profile.lastName,
    avatar: profile.avatar,
    location: profile.location,
    rating: profile.rating,
    reviewsCount: profile.reviewsCount,
    completedDeals: profile.completedDeals,
    xp: profile.xp,
    isVerified: profile.isVerified,
    memberSince: profile.memberSince,
  };
}
