import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Profile, ProfileDocument, ProfileType } from '../../../database/schemas/profile.schema';
import { RequestDocument } from '../../../database/schemas/request.schema';
import { Category } from '../../../database/schemas/category.schema';
import { RequestSubscription } from '../../../database/schemas/request-subscription.schema';
import {
  NotificationCategory,
  NotificationChannel,
} from '../../../database/enums/notification-category.enum';
import { NewRequestsPreference } from '../../../database/schemas/notification-preferences.schema';

export interface MatchedSellerProfile {
  profile: ProfileDocument;
  accountId: string;
  /** Канали з підписок, під які підійшов запит; без підписки — загальні налаштування профілю. */
  channels?: NotificationChannel[];
}

type SubscriptionFilters = Pick<
  RequestSubscription,
  'categories' | 'location' | 'budgetMin' | 'budgetMax'
>;

/** Продавці, яким варто показати новий запит: за підписками або за фільтром у налаштуваннях. */
@Injectable()
export class RequestSubscriptionMatcherService {
  constructor(
    @InjectModel(Profile.name) private profileModel: Model<Profile>,
    @InjectModel(Category.name) private categoryModel: Model<Category>,
    @InjectModel(RequestSubscription.name)
    private requestSubscriptionModel: Model<RequestSubscription>,
  ) {}

  async findMatchingSellerProfiles(request: RequestDocument): Promise<MatchedSellerProfile[]> {
    const [buyerProfile, requestCategoryIds] = await Promise.all([
      this.profileModel.findById(request.buyerId).exec(),
      this.categoryLineage(request.category),
    ]);
    const buyerAccountId = buyerProfile?.accountId?.toString();

    const subscriptionMatches = await this.findFromSubscriptions(
      request,
      requestCategoryIds,
      buyerAccountId,
    );
    const preferenceMatches = await this.findFromEmbeddedPreferences(
      request,
      requestCategoryIds,
      buyerAccountId,
    );

    const seen = new Set(subscriptionMatches.map((match) => match.profile._id.toString()));
    return [
      ...subscriptionMatches,
      ...preferenceMatches.filter((match) => !seen.has(match.profile._id.toString())),
    ];
  }

  private async findFromSubscriptions(
    request: RequestDocument,
    requestCategoryIds: string[],
    buyerAccountId?: string,
  ): Promise<MatchedSellerProfile[]> {
    const subscriptions = await this.requestSubscriptionModel.find({ enabled: true }).lean().exec();
    const matching = subscriptions.filter((subscription) =>
      this.matchesSubscriptionFilters(request, requestCategoryIds, subscription),
    );
    if (matching.length === 0) return [];

    const profiles = await this.profileModel
      .find({
        _id: { $in: matching.map((subscription) => subscription.sellerProfileId) },
        type: ProfileType.SELLER,
        isBlocked: false,
      })
      .exec();
    const profileById = new Map(profiles.map((profile) => [profile._id.toString(), profile]));

    // Кілька підписок одного продавця дають одне сповіщення з усіма їхніми каналами
    const byProfile = new Map<string, MatchedSellerProfile>();
    for (const subscription of matching) {
      const id = subscription.sellerProfileId.toString();
      const profile = profileById.get(id);
      if (!profile) continue;
      if (buyerAccountId && profile.accountId.toString() === buyerAccountId) continue;

      const match = byProfile.get(id) ?? {
        profile,
        accountId: profile.accountId.toString(),
        channels: [],
      };
      match.channels = [...new Set([...(match.channels ?? []), ...(subscription.channels ?? [])])];
      byProfile.set(id, match);
    }
    return [...byProfile.values()];
  }

  private async findFromEmbeddedPreferences(
    request: RequestDocument,
    requestCategoryIds: string[],
    buyerAccountId?: string,
  ): Promise<MatchedSellerProfile[]> {
    const [sellers, withSubscriptions] = await Promise.all([
      this.profileModel
        .find({
          type: ProfileType.SELLER,
          isBlocked: false,
          [`notificationPreferences.${NotificationCategory.NEW_REQUESTS}.enabled`]: true,
        })
        .exec(),
      this.requestSubscriptionModel.distinct('sellerProfileId').exec(),
    ]);
    // Продавець з окремими підписками отримує сповіщення лише за ними
    const hasSubscriptions = new Set(withSubscriptions.map((id) => String(id)));

    const results: MatchedSellerProfile[] = [];
    for (const profile of sellers) {
      if (buyerAccountId && profile.accountId.toString() === buyerAccountId) continue;
      if (hasSubscriptions.has(profile._id.toString())) continue;

      const pref = profile.notificationPreferences?.[NotificationCategory.NEW_REQUESTS] as
        | NewRequestsPreference
        | undefined;
      if (!pref?.enabled) continue;
      if (!this.matchesPreferenceFilters(request, requestCategoryIds, pref)) continue;

      results.push({ profile, accountId: profile.accountId.toString() });
    }
    return results;
  }

  private matchesSubscriptionFilters(
    request: RequestDocument,
    requestCategoryIds: string[],
    subscription: SubscriptionFilters,
  ): boolean {
    if (subscription.location && request.location !== subscription.location) {
      return false;
    }

    if (subscription.budgetMin != null && request.budgetMax < subscription.budgetMin) {
      return false;
    }

    if (subscription.budgetMax != null && request.budgetMin != null) {
      if (request.budgetMin > subscription.budgetMax) {
        return false;
      }
    } else if (subscription.budgetMax != null && request.budgetMax > subscription.budgetMax) {
      return false;
    }

    return this.categoryMatches(requestCategoryIds, subscription.categories);
  }

  private matchesPreferenceFilters(
    request: RequestDocument,
    requestCategoryIds: string[],
    pref: NewRequestsPreference,
  ): boolean {
    if (pref.location && request.location !== pref.location) {
      return false;
    }
    return this.categoryMatches(requestCategoryIds, pref.categories ?? []);
  }

  /** Порожній фільтр — усі категорії; інакше підходить сама категорія запиту або будь-який її предок. */
  private categoryMatches(requestCategoryIds: string[], filterIds: Types.ObjectId[]): boolean {
    if (filterIds.length === 0) return true;
    return filterIds.some((id) => requestCategoryIds.includes(id.toString()));
  }

  /** Категорія запиту разом з її батьківськими — один запит до бази на весь підбір. */
  private async categoryLineage(categoryId?: Types.ObjectId): Promise<string[]> {
    if (!categoryId) return [];
    const category = await this.categoryModel.findById(categoryId).exec();
    if (!category) return [];
    return [category._id, ...(category.path ?? [])].map((id) => id.toString());
  }
}
