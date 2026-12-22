import { escapeRegex } from '../../common/utils/regex.util';
import {
  Injectable,
  Optional,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, QueryFilter } from 'mongoose';
import { I18nContext, I18nService } from 'nestjs-i18n';
import { Request, RequestDocument, RequestStatus } from '../../database/schemas/request.schema';
import { Proposal, ProposalDocument, ProposalStatus } from '../../database/schemas/proposal.schema';
import {
  Category,
  CategoryDocument,
  CategoryTranslations,
} from '../../database/schemas/category.schema';
import { Profile, ProfileDocument, ProfileType } from '../../database/schemas/profile.schema';
import { CreateRequestDto } from './dto/create-request.dto';
import { UpdateRequestDto } from './dto/update-request.dto';
import { GetRequestsDto } from './dto/get-requests.dto';
import { PaginationResult, PaginationUtil } from '../../common/utils/pagination.util';
import { SortUtil } from '../../common/utils/sort.util';
import { XpService } from '../xp/xp.service';
import { AchievementsService } from '../achievements/achievements.service';
import { UploadService } from '../upload/upload.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminTelegramNotifier } from '../telegram/admin-telegram-notifier.service';
import type { RequestSummary } from '../telegram/telegram-format';
import { NotificationType } from '../../database/schemas/notification.schema';
import {
  UNMODERATED_REQUEST_STATUSES,
  publicRequestStatusFilter,
} from '../../common/utils/public-fields';

type PopulatedBuyer = {
  _id: Types.ObjectId;
  rating?: number;
  location?: string;
  memberSince?: Date;
  completedDeals?: number;
  xp?: number;
  name: string;
  lastName?: string;
  avatar?: string;
};

type LeanRequest = Omit<Request, 'buyerId' | 'category'> & {
  buyerId?: PopulatedBuyer;
  category?: Category & { _id: Types.ObjectId };
};

export type FormattedRequest = Omit<LeanRequest, 'category'> & {
  category?: { id: string; name: string };
};

export type PopulatedRequestDocument = Omit<RequestDocument, 'buyerId' | 'category'> & {
  buyerId: PopulatedBuyer;
  category: Category;
};

const UNMODERATED_STATUSES = UNMODERATED_REQUEST_STATUSES;

/** Запит із цими статусами вже не редагується: угода триває або завершена, чи запит скасовано. */
const EDIT_LOCKED_STATUSES: RequestStatus[] = [
  RequestStatus.CLOSED,
  RequestStatus.COMPLETED,
  RequestStatus.CANCELLED,
];

/** Поля, які перевіряє модератор: їхня зміна знову відправляє запит на модерацію. */
const MODERATED_FIELDS = ['title', 'description', 'images', 'category'];
const REVIEW_AGAIN_FROM: RequestStatus[] = [RequestStatus.ACTIVE, RequestStatus.REJECTED];

const URGENCY_MAP: Record<number, string> = {
  1: 'Гнучко',
  2: 'Протягом тижня',
  3: '2-3 дні',
  4: 'Терміново',
};

@Injectable()
export class RequestsService {
  constructor(
    @InjectModel(Request.name) private requestModel: Model<RequestDocument>,
    @InjectModel(Proposal.name) private proposalModel: Model<ProposalDocument>,
    @InjectModel(Category.name) private categoryModel: Model<CategoryDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    private xpService: XpService,
    private achievementsService: AchievementsService,
    private readonly i18n: I18nService,
    private readonly uploadService: UploadService,
    private readonly notificationsService: NotificationsService,
    @Optional() private readonly adminNotifier?: AdminTelegramNotifier,
  ) {}

  async create(createRequestDto: CreateRequestDto, buyerProfileId: string) {
    const profile = await this.profileModel.findById(buyerProfileId).exec();
    if (!profile || profile.type !== ProfileType.BUYER) {
      throw new ForbiddenException(
        this.i18n.t('common.auth.unauthorized', { lang: I18nContext.current()?.lang }),
      );
    }
    if (createRequestDto.budgetMax < (createRequestDto.budgetMin || 0)) {
      throw new BadRequestException(
        this.i18n.t('common.requests.budget_min_max_error', { lang: I18nContext.current()?.lang }),
      );
    }

    await this.uploadService.assertKnownUrls(createRequestDto.images);

    const request = new this.requestModel({
      ...createRequestDto,
      buyerId: new Types.ObjectId(buyerProfileId),
      // Новий запит чекає на схвалення адміном; публічно з'явиться після approve
      status: RequestStatus.PENDING,
    });

    await request.save();

    if (createRequestDto.images && createRequestDto.images.length > 0) {
      await this.uploadService.confirmUploads(createRequestDto.images, request._id.toString());
    }

    // Досвід за запит нараховується після першого схвалення модератором (rewardFirstApproval),
    // а не тут: інакше його можна накрутити, створюючи й видаляючи запити

    // Продавців сповіщаємо після схвалення (AdminService.approveRequest), а не при створенні;
    // модераторам пишемо одразу, щоб запит не чекав, поки хтось відкриє адмінку
    void this.notifyModerators(request, false);

    return request;
  }

  /** Короткий опис запиту для повідомлень у Telegram. */
  private async summarizeRequest(request: RequestDocument): Promise<RequestSummary> {
    const raw = request.category as unknown as { _id?: Types.ObjectId } | Types.ObjectId | null;
    const categoryId = raw && typeof raw === 'object' && '_id' in raw ? raw._id : raw;
    const category = categoryId
      ? await this.categoryModel.findById(categoryId).select('translations').lean().exec()
      : null;
    return {
      title: request.title,
      description: request.description,
      category: category
        ? { uk: category.translations?.uk?.title, en: category.translations?.en?.title }
        : null,
      budgetMin: request.budgetMin,
      budgetMax: request.budgetMax,
      location: request.location,
      itemCondition: request.itemCondition,
      urgency: request.urgency,
    };
  }

  private async notifyModerators(request: RequestDocument, resubmitted: boolean): Promise<void> {
    if (!this.adminNotifier) return;
    try {
      const summary = await this.summarizeRequest(request);
      await this.adminNotifier.notifyRequestPending(request._id.toString(), summary, resubmitted);
    } catch {
      // Сповіщення модераторам не повинно впливати на збереження запиту
    }
  }

  /** Досвід покупцеві за запит, що пройшов модерацію вперше. */
  async rewardFirstApproval(request: RequestDocument): Promise<void> {
    const buyerProfileId = request.buyerId.toString();
    await this.xpService.awardXp(buyerProfileId, 10);
    await this.achievementsService.checkAndUnlockAchievements(buyerProfileId);
  }

  async notifySellersAboutNewRequest(request: RequestDocument): Promise<void> {
    const [matches, summary] = await Promise.all([
      this.notificationsService.findMatchingSellerProfiles(request),
      this.summarizeRequest(request),
    ]);

    await Promise.all(
      matches.map((match) =>
        this.notificationsService.dispatch({
          type: NotificationType.NEW_REQUEST_IN_CATEGORY,
          accountId: match.accountId,
          profileId: match.profile._id.toString(),
          metadata: {
            requestId: request._id.toString(),
            requestTitle: request.title,
          },
          link: `/request/${request._id.toString()}`,
          channels: match.channels,
          details: { request: summary },
        }),
      ),
    );
  }

  // async findFeed(
  //   dto: GetRequestsDto,
  //   userProfileId: string,
  // ): Promise<PaginationResult<FormattedRequest>> {
  //   const profile = await this.profileModel.findById(userProfileId).exec();
  //   if (!profile) {
  //     throw new NotFoundException(
  //       this.i18n.t('common.profile.not_found', { lang: I18nContext.current()?.lang }),
  //     );
  //   }

  //   const feedDto = { ...dto };
  //   if (!feedDto.location && profile.location) {
  //     feedDto.location = profile.location;
  //   }

  //   return this.findAll(feedDto, userProfileId);
  // }

  async findAllByProfileId(
    dto: GetRequestsDto,
    profileId: string,
    viewerProfileId?: string,
  ): Promise<PaginationResult<FormattedRequest>> {
    const page = PaginationUtil.normalizePage(dto.page);
    const pageSize = PaginationUtil.normalizePageSize(dto.pageSize);
    const skip = PaginationUtil.getSkip(page, pageSize);

    const query: QueryFilter<RequestDocument> = {
      buyerId: new Types.ObjectId(profileId),
    };

    if (dto.status) {
      query.status = dto.status;
    }

    // Запити на модерації/відхилені бачить лише їхній автор
    if (viewerProfileId !== profileId) {
      query.status = publicRequestStatusFilter(dto.status);
    }

    if (dto.search) {
      query.$or = [
        { title: { $regex: escapeRegex(dto.search), $options: 'i' } },
        { description: { $regex: escapeRegex(dto.search), $options: 'i' } },
      ];
    }

    const sortObj = SortUtil.buildSortObject(dto.sort);
    const sort = (sortObj && typeof sortObj === 'object'
      ? sortObj
      : { createdAt: -1 }) as unknown as Record<string, 1 | -1>;

    const results = (await this.requestModel
      .find(query)
      .populate([
        {
          path: 'buyerId',
          select: 'rating location memberSince completedDeals xp name lastName avatar',
        },
        { path: 'category' },
      ])
      .sort(sort)
      .skip(skip)
      .limit(pageSize)
      .lean()
      .exec()) as unknown as LeanRequest[];

    const count = await this.requestModel.countDocuments(query).exec();

    const formattedResults = results.map((request) => this.formatLeanRequest(request));

    return PaginationUtil.createPaginationResult(
      formattedResults,
      count,
      page,
      pageSize,
      `/api/requests/by-profile/${profileId}`,
      dto,
    );
  }

  async findAll(dto: GetRequestsDto): Promise<PaginationResult<FormattedRequest>> {
    const page = PaginationUtil.normalizePage(dto.page);
    const pageSize = PaginationUtil.normalizePageSize(dto.pageSize);
    const skip = PaginationUtil.getSkip(page, pageSize);

    const query: QueryFilter<RequestDocument> = {};

    // Default to active requests if no status specified
    // Публічний список ніколи не показує запити на модерації та відхилені
    if (
      !dto.status ||
      dto.status === RequestStatus.PENDING ||
      dto.status === RequestStatus.REJECTED
    ) {
      query.status = RequestStatus.ACTIVE;
    } else {
      query.status = dto.status;
    }

    if (dto.category) {
      // 1. Validate if category is a valid ObjectId
      if (!Types.ObjectId.isValid(dto.category)) {
        return PaginationUtil.createPaginationResult([], 0, page, pageSize, '/api/requests', dto);
      }

      // 2. Find root category by ID
      const rootCategory = await this.categoryModel
        .findById(dto.category)
        .select('_id')
        .lean()
        .exec();

      // 3. If category not found - return empty result
      if (!rootCategory) {
        return PaginationUtil.createPaginationResult([], 0, page, pageSize, '/api/requests', dto);
      }

      // 4. Get all subcategories + the category itself
      const categoriesAndDescendants = await this.categoryModel
        .find({
          $or: [
            { _id: rootCategory._id },
            { path: { $in: [rootCategory._id] } }, // path is array of ObjectIds
          ],
        })
        .select('_id')
        .lean()
        .exec();

      // 5. Extract IDs
      const categoryIds = categoriesAndDescendants.map((cat) => cat._id.toString());

      // 6. Filter for Request
      query.category = { $in: categoryIds };
    }

    if (dto.location) {
      query.location = { $regex: escapeRegex(dto.location), $options: 'i' };
    }

    if (dto.budgetMin !== undefined) {
      query.budgetMax = { $gte: dto.budgetMin };
    }

    if (dto.budgetMax !== undefined) {
      query.budgetMin = { $lte: dto.budgetMax };
    }

    if (dto.search) {
      query.$or = [
        { title: { $regex: escapeRegex(dto.search), $options: 'i' } },
        { description: { $regex: escapeRegex(dto.search), $options: 'i' } },
      ];
    }

    const sortObj = SortUtil.buildSortObject(dto.sort);
    const sort = (sortObj && typeof sortObj === 'object'
      ? sortObj
      : { createdAt: -1 }) as unknown as Record<string, 1 | -1>;

    const results = (await this.requestModel
      .find(query)
      .populate([
        {
          path: 'buyerId',
          select: 'rating location memberSince completedDeals xp name lastName avatar',
        },
        { path: 'category' },
      ])
      .sort(sort)
      .skip(skip)
      .limit(pageSize)
      .lean()
      .exec()) as unknown as LeanRequest[];

    const count = await this.requestModel.countDocuments(query).exec();

    const formattedResults = results.map((request) => this.formatLeanRequest(request));

    return PaginationUtil.createPaginationResult(
      formattedResults,
      count,
      page,
      pageSize,
      '/api/requests',
      dto,
    );
  }

  async findOne(id: string): Promise<PopulatedRequestDocument> {
    const request = await this.requestModel
      .findByIdAndUpdate(id, { $inc: { views: 1 } }, { returnDocument: 'after' })
      .populate([
        {
          path: 'buyerId',
          select: 'rating location memberSince completedDeals xp name lastName avatar',
        },
        { path: 'category' },
      ])
      .exec();

    if (!request) {
      throw new NotFoundException(
        this.i18n.t('common.requests.request_not_found', {
          lang: I18nContext.current()?.lang,
          args: { id },
        }),
      );
    }

    return request as unknown as PopulatedRequestDocument;
  }

  async getById(id: string, viewerProfileId?: string): Promise<FormattedRequest> {
    const request = await this.findOne(id);

    if (UNMODERATED_STATUSES.includes(request.status)) {
      const buyer = request.buyerId as unknown as { _id?: Types.ObjectId };
      const ownerId = buyer?._id?.toString();
      if (!viewerProfileId || viewerProfileId !== ownerId) {
        throw new NotFoundException(
          this.i18n.t('common.requests.request_not_found', {
            lang: I18nContext.current()?.lang,
            args: { id },
          }),
        );
      }
    }

    const [pendingCount, rejectedCount] = await Promise.all([
      this.proposalModel.countDocuments({
        requestId: new Types.ObjectId(id),
        status: ProposalStatus.PENDING,
        hiddenByModeration: { $ne: true },
      }),
      this.proposalModel.countDocuments({
        requestId: new Types.ObjectId(id),
        status: ProposalStatus.REJECTED,
        hiddenByModeration: { $ne: true },
      }),
    ]);

    const requestObj = request.toObject() as unknown as LeanRequest;

    if (
      request.pendingProposalsCount !== pendingCount ||
      request.rejectedProposalsCount !== rejectedCount
    ) {
      await this.requestModel
        .updateOne(
          { _id: id },
          {
            pendingProposalsCount: pendingCount,
            rejectedProposalsCount: rejectedCount,
          },
        )
        .exec();
    }

    requestObj.pendingProposalsCount = pendingCount;
    requestObj.rejectedProposalsCount = rejectedCount;

    return this.formatLeanRequest(requestObj);
  }

  private formatLeanRequest(request: LeanRequest): FormattedRequest {
    const lang = (I18nContext.current()?.lang || 'uk') as keyof CategoryTranslations;

    const formatted: FormattedRequest = {
      ...request,
      category: undefined,
    };
    // Службова інформація модерації не віддається клієнтам
    delete (formatted as { moderationLog?: unknown }).moderationLog;
    delete (formatted as { moderatedBy?: unknown }).moderatedBy;

    if (request.buyerId && '_id' in request.buyerId) {
      formatted.buyerId = request.buyerId;
    }

    if (request.category && request.category.translations) {
      const category = request.category;
      const translations = category.translations;
      formatted.category = {
        id: category._id.toString(),
        name: translations[lang]?.title || translations['uk']?.title || '',
      };
    }

    return formatted;
  }

  async update(
    id: string,
    updateRequestDto: UpdateRequestDto,
    buyerProfileId: string,
  ): Promise<Request> {
    const request = await this.findOne(id);
    const buyerIdStr =
      typeof request.buyerId === 'object' && request.buyerId && '_id' in request.buyerId
        ? (request.buyerId as { _id: Types.ObjectId })._id.toString()
        : String(request.buyerId);
    if (buyerIdStr !== buyerProfileId) {
      throw new ForbiddenException(
        this.i18n.t('common.requests.forbidden_update_request', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    if (EDIT_LOCKED_STATUSES.includes(request.status)) {
      throw new BadRequestException(
        this.i18n.t('common.requests.cannot_update_closed_request', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    // Calculate changes
    await this.uploadService.assertKnownUrls(updateRequestDto.images, request.images || []);

    const changes: Array<{ field: string; oldValue: any; newValue: any }> = [];

    if (updateRequestDto.title !== undefined && updateRequestDto.title !== request.title) {
      changes.push({
        field: 'title',
        oldValue: request.title,
        newValue: updateRequestDto.title,
      });
    }
    if (
      updateRequestDto.description !== undefined &&
      updateRequestDto.description !== request.description
    ) {
      changes.push({
        field: 'description',
        oldValue: request.description,
        newValue: updateRequestDto.description,
      });
    }
    if (
      updateRequestDto.budgetMin !== undefined &&
      updateRequestDto.budgetMin !== request.budgetMin
    ) {
      changes.push({
        field: 'budgetMin',
        oldValue: request.budgetMin,
        newValue: updateRequestDto.budgetMin,
      });
    }
    if (
      updateRequestDto.budgetMax !== undefined &&
      updateRequestDto.budgetMax !== request.budgetMax
    ) {
      changes.push({
        field: 'budgetMax',
        oldValue: request.budgetMax,
        newValue: updateRequestDto.budgetMax,
      });
    }
    if (updateRequestDto.location !== undefined && updateRequestDto.location !== request.location) {
      changes.push({
        field: 'location',
        oldValue: request.location,
        newValue: updateRequestDto.location,
      });
    }
    if (updateRequestDto.urgency !== undefined && updateRequestDto.urgency !== request.urgency) {
      changes.push({
        field: 'urgency',
        oldValue: {
          value: request.urgency,
          label: URGENCY_MAP[request.urgency] || String(request.urgency),
        },
        newValue: {
          value: updateRequestDto.urgency,
          label: URGENCY_MAP[updateRequestDto.urgency] || String(updateRequestDto.urgency),
        },
      });
    }
    if (
      updateRequestDto.itemCondition !== undefined &&
      updateRequestDto.itemCondition !== request.itemCondition
    ) {
      changes.push({
        field: 'itemCondition',
        oldValue: request.itemCondition,
        newValue: updateRequestDto.itemCondition,
      });
    }

    if (updateRequestDto.category !== undefined) {
      let currentCategoryId: string | undefined;

      if (request.category && typeof request.category === 'object' && '_id' in request.category) {
        currentCategoryId = (request.category as any)._id.toString();
      } else if (request.category) {
        currentCategoryId = String(request.category);
      }

      if (currentCategoryId !== updateRequestDto.category) {
        const lang = (I18nContext.current()?.lang || 'uk') as keyof CategoryTranslations;
        const newCategory = await this.categoryModel
          .findById(updateRequestDto.category)
          .lean()
          .exec();

        const getCategoryName = (cat: any): string => {
          if (!cat) return 'Unknown';
          if (typeof cat === 'object' && 'translations' in cat) {
            const translations = (cat as Category).translations;
            return translations[lang]?.title || translations['uk']?.title || 'Unknown';
          }
          return 'Unknown';
        };

        changes.push({
          field: 'category',
          oldValue: {
            id: currentCategoryId,
            name: getCategoryName(request.category),
          },
          newValue: {
            id: updateRequestDto.category,
            name: getCategoryName(newCategory),
          },
        });
      }
    }

    if (updateRequestDto.images !== undefined) {
      const oldImages = request.images || [];
      const newImages = updateRequestDto.images || [];
      if (JSON.stringify(oldImages) !== JSON.stringify(newImages)) {
        changes.push({ field: 'images', oldValue: oldImages, newValue: newImages });
      }
    }

    // Track edit history
    const editEntry = {
      timestamp: new Date(),
      changes: changes.length > 0 ? changes : undefined,
    };
    request.edits.push(editEntry);

    // Часткове оновлення: поля, яких немає в запиті, не затираємо порожніми значеннями
    Object.assign(
      request,
      Object.fromEntries(
        Object.entries(updateRequestDto).filter(([, value]) => value !== undefined),
      ),
    );

    if (request.budgetMax < (request.budgetMin || 0)) {
      throw new BadRequestException(
        this.i18n.t('common.requests.budget_min_max_error', { lang: I18nContext.current()?.lang }),
      );
    }

    // Інакше після схвалення можна було б підмінити текст і фото без перевірки
    const contentChanged = changes.some((change) => MODERATED_FIELDS.includes(change.field));
    const backToReview = contentChanged && REVIEW_AGAIN_FROM.includes(request.status);
    if (backToReview) {
      request.status = RequestStatus.PENDING;
      request.rejectionReason = undefined;
    }

    await request.save();
    if (backToReview) void this.notifyModerators(request as unknown as RequestDocument, true);

    if (updateRequestDto.images && updateRequestDto.images.length > 0) {
      await this.uploadService.confirmUploads(updateRequestDto.images, request._id.toString());
    }

    return request as unknown as Request;
  }

  async cancel(id: string, buyerProfileId: string): Promise<Request> {
    const request = await this.findOne(id);
    const buyerIdStr =
      typeof request.buyerId === 'object' && request.buyerId && '_id' in request.buyerId
        ? (request.buyerId as { _id: Types.ObjectId })._id.toString()
        : String(request.buyerId);

    if (buyerIdStr !== buyerProfileId) {
      throw new ForbiddenException(
        this.i18n.t('common.requests.forbidden_update_request', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    if (
      request.status === RequestStatus.CLOSED ||
      request.status === RequestStatus.COMPLETED ||
      request.status === RequestStatus.CANCELLED
    ) {
      throw new BadRequestException(
        this.i18n.t('common.requests.cannot_cancel_request', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    request.status = RequestStatus.CANCELLED;
    await request.save();

    return request as unknown as Request;
  }

  async remove(id: string, buyerProfileId: string): Promise<{ success: boolean }> {
    const request = await this.findOne(id);
    const buyerIdStr =
      typeof request.buyerId === 'object' && request.buyerId && '_id' in request.buyerId
        ? (request.buyerId as { _id: Types.ObjectId })._id.toString()
        : String(request.buyerId);
    if (buyerIdStr !== buyerProfileId) {
      throw new ForbiddenException(
        this.i18n.t('common.requests.forbidden_delete_request', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    if (request.status === RequestStatus.CLOSED || request.status === RequestStatus.COMPLETED) {
      throw new BadRequestException(
        this.i18n.t('common.requests.cannot_delete_request_with_deal', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    await this.requestModel.deleteOne({ _id: id }).exec();
    return { success: true };
  }

  async incrementProposalsCount(requestId: string) {
    await this.requestModel.updateOne({ _id: requestId }, { $inc: { proposalsCount: 1 } }).exec();
  }

  async findAllWithProposalsByProfileId(
    dto: GetRequestsDto,
    profileId: string,
  ): Promise<PaginationResult<FormattedRequest>> {
    const page = PaginationUtil.normalizePage(dto.page);
    const pageSize = PaginationUtil.normalizePageSize(dto.pageSize);
    const skip = PaginationUtil.getSkip(page, pageSize);

    // 1. Find all proposals by the given profileId
    const proposals = await this.proposalModel
      .find({ sellerId: new Types.ObjectId(profileId) })
      .select('requestId')
      .lean()
      .exec();

    // 2. Extract unique request IDs
    const requestIds = [...new Set(proposals.map((p) => p.requestId.toString()))].map(
      (id) => new Types.ObjectId(id),
    );

    // 3. Build the query for requests
    // Публічний ендпоінт: запити на модерації та відхилені не показуються
    const query: QueryFilter<RequestDocument> = {
      _id: { $in: requestIds },
      status: publicRequestStatusFilter(dto.status),
    };

    if (dto.search) {
      query.$or = [
        { title: { $regex: escapeRegex(dto.search), $options: 'i' } },
        { description: { $regex: escapeRegex(dto.search), $options: 'i' } },
      ];
    }

    // 4. Sort and paginate
    const sortObj = SortUtil.buildSortObject(dto.sort);
    const sort = (sortObj && typeof sortObj === 'object'
      ? sortObj
      : { createdAt: -1 }) as unknown as Record<string, 1 | -1>;

    const results = (await this.requestModel
      .find(query)
      .populate([
        {
          path: 'buyerId',
          select: 'rating location memberSince completedDeals xp name lastName avatar',
        },
        { path: 'category' },
      ])
      .sort(sort)
      .skip(skip)
      .limit(pageSize)
      .lean()
      .exec()) as unknown as LeanRequest[];

    const count = await this.requestModel.countDocuments(query).exec();

    const formattedResults = results.map((request) => this.formatLeanRequest(request));

    return PaginationUtil.createPaginationResult(
      formattedResults,
      count,
      page,
      pageSize,
      `/api/requests/proposals/${profileId}`,
      dto,
    );
  }
}
