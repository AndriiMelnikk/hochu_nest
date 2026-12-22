import {
  Injectable,
  Logger,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types, QueryFilter } from 'mongoose';
import { I18nContext, I18nService } from 'nestjs-i18n';
import { Proposal, ProposalDocument, ProposalStatus } from '../../database/schemas/proposal.schema';
import { Request, RequestDocument, RequestStatus } from '../../database/schemas/request.schema';
import { Profile, ProfileDocument, ProfileType } from '../../database/schemas/profile.schema';
import { CreateProposalDto } from './dto/create-proposal.dto';
import { UpdateProposalDto } from './dto/update-proposal.dto';

import { XpService } from '../xp/xp.service';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UploadService } from '../upload/upload.service';
import { NotificationType } from '../../database/schemas/notification.schema';
import { ProposalRejectionReason } from './proposals.constants';
import { GetProposalsByRequestDto } from './dto/get-proposals-by-request.dto';
import { PaginationResult, PaginationUtil } from '../../common/utils/pagination.util';
import type { ProposalSummary } from '../telegram/telegram-format';
import {
  HIDDEN_PROPOSAL_FIELDS,
  HIDDEN_REQUEST_FIELDS,
  UNMODERATED_REQUEST_STATUSES,
} from '../../common/utils/public-fields';

const PUBLIC_SELLER_FIELDS = 'name lastName avatar rating location memberSince completedDeals xp';

/** Для Telegram: що запропоновано; `seller` — лише покупцеві, сам продавець себе знає. */
function summarizeProposal(proposal: ProposalDocument, seller?: ProfileDocument): ProposalSummary {
  return {
    title: proposal.title,
    description: seller ? proposal.description : null,
    price: proposal.price,
    estimatedTime: proposal.estimatedTime,
    warranty: proposal.warranty,
    itemCondition: proposal.itemCondition,
    seller: seller && {
      name: [seller.name, seller.lastName].filter(Boolean).join(' '),
      rating: seller.rating,
      completedDeals: seller.completedDeals,
    },
  };
}

@Injectable()
export class ProposalsService {
  private readonly logger = new Logger(ProposalsService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Proposal.name) private proposalModel: Model<ProposalDocument>,
    @InjectModel(Request.name) private requestModel: Model<RequestDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    private xpService: XpService,
    private achievementsService: AchievementsService,
    private notificationsService: NotificationsService,
    private readonly i18n: I18nService,
    private uploadService: UploadService,
  ) {}

  async create(requestId: string, createProposalDto: CreateProposalDto, sellerProfileId: string) {
    const request = await this.requestModel.findById(requestId).exec();
    if (!request) {
      throw new NotFoundException(
        this.i18n.t('common.proposals.request_not_found', {
          lang: I18nContext.current()?.lang,
          args: { id: requestId },
        }),
      );
    }

    if (request.status !== RequestStatus.ACTIVE) {
      throw new BadRequestException(
        this.i18n.t('common.proposals.request_not_active', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const sellerProfile = await this.profileModel.findById(sellerProfileId).exec();
    if (!sellerProfile || sellerProfile.type !== ProfileType.SELLER) {
      throw new ForbiddenException(
        this.i18n.t('common.auth.unauthorized', { lang: I18nContext.current()?.lang }),
      );
    }

    if (!this.hasContactChannels(sellerProfile.contacts)) {
      throw new BadRequestException(
        this.i18n.t('common.proposals.no_contacts', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const buyerProfile = await this.profileModel.findById(request.buyerId).exec();
    if (buyerProfile && buyerProfile.accountId.equals(sellerProfile.accountId)) {
      throw new ForbiddenException(
        this.i18n.t('common.proposals.cannot_propose_own_request', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const existingProposal = await this.proposalModel
      .findOne({
        requestId: new Types.ObjectId(requestId),
        sellerId: new Types.ObjectId(sellerProfileId),
      })
      .exec();

    if (existingProposal) {
      throw new BadRequestException(
        this.i18n.t('common.proposals.already_proposed', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    await this.uploadService.assertKnownUrls(createProposalDto.images);

    const proposal = new this.proposalModel({
      ...createProposalDto,
      requestId: new Types.ObjectId(requestId),
      sellerId: new Types.ObjectId(sellerProfileId),
      status: ProposalStatus.PENDING,
    });

    try {
      await proposal.save();
    } catch (error) {
      // Два одночасні запити: другий відхиляє унікальний індекс (запит + продавець)
      if ((error as { code?: number }).code === 11000) {
        throw new BadRequestException(
          this.i18n.t('common.proposals.already_proposed', { lang: I18nContext.current()?.lang }),
        );
      }
      throw error;
    }

    if (createProposalDto.images && createProposalDto.images.length > 0) {
      await this.uploadService.confirmUploads(createProposalDto.images, proposal._id.toString());
    }

    await this.requestModel
      .updateOne({ _id: requestId }, { $inc: { proposalsCount: 1, pendingProposalsCount: 1 } })
      .exec();

    await this.xpService.awardXp(sellerProfileId, 5);
    await this.achievementsService.checkAndUnlockAchievements(sellerProfileId);

    const buyerProfileDoc = await this.profileModel.findById(request.buyerId).exec();
    if (buyerProfileDoc) {
      await this.notificationsService.dispatch({
        type: NotificationType.NEW_PROPOSAL,
        accountId: buyerProfileDoc.accountId.toString(),
        profileId: buyerProfileDoc._id.toString(),
        metadata: {
          requestId,
          proposalId: proposal._id.toString(),
          requestTitle: request.title,
        },
        link: `/request/${requestId}`,
        details: { proposal: summarizeProposal(proposal, sellerProfile) },
      });
    }

    return proposal.populate([
      {
        path: 'sellerId',
        select: 'name lastName avatar rating location memberSince completedDeals xp',
      },
      {
        path: 'requestId',
      },
    ]);
  }

  async findAllByRequest(
    requestId: string,
    dto: GetProposalsByRequestDto,
  ): Promise<PaginationResult<ProposalDocument>> {
    const page = PaginationUtil.normalizePage(dto.page);
    const pageSize = PaginationUtil.normalizePageSize(dto.pageSize);
    const skip = PaginationUtil.getSkip(page, pageSize);

    const query: QueryFilter<ProposalDocument> = {
      requestId: new Types.ObjectId(requestId),
      hiddenByModeration: { $ne: true },
    };

    if (dto.status) {
      query.status = { $in: dto.status };
    } else {
      query.status = { $ne: ProposalStatus.WITHDRAWN };
    }

    const results = await this.proposalModel
      .find(query)
      .select(HIDDEN_PROPOSAL_FIELDS)
      .populate({ path: 'sellerId', select: PUBLIC_SELLER_FIELDS })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .exec();
    const count = await this.proposalModel.countDocuments(query).exec();

    const baseUrl = `/api/proposals/requests/${requestId}`;
    const resultsArray = results as unknown as ProposalDocument[];
    const paginationResult = PaginationUtil.createPaginationResult(
      resultsArray,
      count,
      page,
      pageSize,
      baseUrl,
      {
        page,
        pageSize,
      },
    );

    return paginationResult;
  }

  async canPropose(
    requestId: string,
    accountId: string,
    sellerProfileId: string,
  ): Promise<{ canPropose: boolean; reason?: ProposalRejectionReason }> {
    const request = await this.requestModel.findById(requestId).exec();
    if (!request) {
      return { canPropose: false, reason: ProposalRejectionReason.REQUEST_NOT_FOUND };
    }

    if (request.status !== RequestStatus.ACTIVE) {
      return { canPropose: false, reason: ProposalRejectionReason.REQUEST_NOT_ACTIVE };
    }

    const buyerProfile = await this.profileModel.findById(request.buyerId).exec();
    if (buyerProfile && buyerProfile.accountId.toString() === accountId) {
      return { canPropose: false, reason: ProposalRejectionReason.OWN_REQUEST };
    }

    const sellerProfile = await this.profileModel
      .findOne({ _id: sellerProfileId, accountId: new Types.ObjectId(accountId) })
      .exec();

    if (!sellerProfile || sellerProfile.type !== ProfileType.SELLER) {
      return { canPropose: false, reason: ProposalRejectionReason.NOT_SELLER };
    }

    if (
      sellerProfile.isBlocked &&
      (!sellerProfile.blockedUntil || sellerProfile.blockedUntil > new Date())
    ) {
      return { canPropose: false, reason: ProposalRejectionReason.USER_BLOCKED };
    }

    if (!this.hasContactChannels(sellerProfile.contacts)) {
      return { canPropose: false, reason: ProposalRejectionReason.NO_CONTACTS };
    }

    const existingProposal = await this.proposalModel
      .findOne({
        requestId: new Types.ObjectId(requestId),
        sellerId: new Types.ObjectId(sellerProfileId),
      })
      .exec();

    if (existingProposal) {
      if (existingProposal.status === ProposalStatus.WITHDRAWN) {
        // The user already proposed and withdrew, so they cannot propose again.
        return { canPropose: false, reason: ProposalRejectionReason.ALREADY_PROPOSED };
      }
      return { canPropose: false, reason: ProposalRejectionReason.ALREADY_PROPOSED };
    }

    return { canPropose: true };
  }

  async findOne(id: string) {
    const proposal = await this.proposalModel
      .findById(id)
      .populate({
        path: 'sellerId',
        select: 'name lastName avatar rating location memberSince completedDeals xp',
      })
      .populate('requestId')
      .exec();

    if (!proposal) {
      throw new NotFoundException(
        this.i18n.t('common.proposals.proposal_not_found', {
          lang: I18nContext.current()?.lang,
          args: { id },
        }),
      );
    }

    return proposal;
  }

  /** Пропозиція для сторінки: без службових полів модерації; приховану бачить лише автор. */
  async getPublic(id: string, viewerProfileId?: string) {
    const proposal = await this.proposalModel
      .findById(id)
      .select(HIDDEN_PROPOSAL_FIELDS)
      .populate({ path: 'sellerId', select: PUBLIC_SELLER_FIELDS })
      .populate({ path: 'requestId', select: HIDDEN_REQUEST_FIELDS })
      .exec();

    const hidden = await this.proposalModel.exists({ _id: id, hiddenByModeration: true }).exec();
    if (!proposal || (hidden && this.sellerIdOf(proposal) !== viewerProfileId)) {
      throw new NotFoundException(this.t('proposals.proposal_not_found', { id }));
    }

    // Запит після редагування знову на модерації: його новий текст стороннім не показуємо
    const request = proposal.requestId as unknown as {
      _id: Types.ObjectId;
      status?: RequestStatus;
      buyerId?: Types.ObjectId;
    } | null;
    if (
      request?.status &&
      UNMODERATED_REQUEST_STATUSES.includes(request.status) &&
      request.buyerId?.toString() !== viewerProfileId
    ) {
      const result = proposal.toObject();
      (result as { requestId: unknown }).requestId = {
        _id: request._id,
        status: request.status,
        buyerId: request.buyerId,
      };
      return result;
    }
    return proposal;
  }

  async update(id: string, updateProposalDto: UpdateProposalDto, sellerProfileId: string) {
    const proposal = await this.findOne(id);
    const sellerIdStr =
      typeof proposal.sellerId === 'object' && proposal.sellerId && '_id' in proposal.sellerId
        ? (proposal.sellerId as { _id: Types.ObjectId })._id.toString()
        : (proposal.sellerId as Types.ObjectId).toString();

    if (sellerIdStr !== sellerProfileId) {
      throw new ForbiddenException(
        this.i18n.t('common.proposals.forbidden_update_proposal', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    if (proposal.status !== ProposalStatus.PENDING) {
      throw new BadRequestException(
        this.i18n.t('common.proposals.proposal_not_pending', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    // Calculate changes
    await this.uploadService.assertKnownUrls(updateProposalDto.images, proposal.images || []);

    const changes: Array<{ field: string; oldValue: any; newValue: any }> = [];

    if (updateProposalDto.price !== undefined && updateProposalDto.price !== proposal.price) {
      changes.push({
        field: 'price',
        oldValue: proposal.price,
        newValue: updateProposalDto.price,
      });
    }
    if (updateProposalDto.title !== undefined && updateProposalDto.title !== proposal.title) {
      changes.push({
        field: 'title',
        oldValue: proposal.title,
        newValue: updateProposalDto.title,
      });
    }
    if (
      updateProposalDto.description !== undefined &&
      updateProposalDto.description !== proposal.description
    ) {
      changes.push({
        field: 'description',
        oldValue: proposal.description,
        newValue: updateProposalDto.description,
      });
    }
    if (
      updateProposalDto.estimatedTime !== undefined &&
      updateProposalDto.estimatedTime !== proposal.estimatedTime
    ) {
      changes.push({
        field: 'estimatedTime',
        oldValue: proposal.estimatedTime,
        newValue: updateProposalDto.estimatedTime,
      });
    }
    if (
      updateProposalDto.warranty !== undefined &&
      updateProposalDto.warranty !== proposal.warranty
    ) {
      changes.push({
        field: 'warranty',
        oldValue: proposal.warranty,
        newValue: updateProposalDto.warranty,
      });
    }
    if (
      updateProposalDto.itemCondition !== undefined &&
      updateProposalDto.itemCondition !== proposal.itemCondition
    ) {
      changes.push({
        field: 'itemCondition',
        oldValue: proposal.itemCondition,
        newValue: updateProposalDto.itemCondition,
      });
    }

    if (updateProposalDto.images !== undefined) {
      const oldImages = proposal.images || [];
      const newImages = updateProposalDto.images || [];
      if (JSON.stringify(oldImages) !== JSON.stringify(newImages)) {
        changes.push({ field: 'images', oldValue: oldImages, newValue: newImages });
      }
    }

    // Track edit history
    const editEntry = {
      timestamp: new Date(),
      changes: changes.length > 0 ? changes : undefined,
    };

    if (!proposal.edits) {
      proposal.edits = [];
    }
    proposal.edits.push(editEntry);

    Object.assign(proposal, updateProposalDto);
    await proposal.save();

    if (updateProposalDto.images && updateProposalDto.images.length > 0) {
      await this.uploadService.confirmUploads(updateProposalDto.images, proposal._id.toString());
    }

    return proposal;
  }

  async withdraw(id: string, sellerProfileId: string) {
    const proposal = await this.findOne(id);
    const request = await this.requestModel.findById(proposal.requestId).exec();

    if (!request) {
      throw new NotFoundException(
        this.i18n.t('common.proposals.request_not_found_short', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const sellerIdStr =
      typeof proposal.sellerId === 'object' && proposal.sellerId && '_id' in proposal.sellerId
        ? (proposal.sellerId as { _id: Types.ObjectId })._id.toString()
        : (proposal.sellerId as Types.ObjectId).toString();

    if (sellerIdStr !== sellerProfileId) {
      throw new ForbiddenException(
        this.i18n.t('common.proposals.only_owner_withdraw', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    if (proposal.status !== ProposalStatus.PENDING) {
      throw new BadRequestException(
        this.i18n.t('common.proposals.proposal_not_pending', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const withdrawn = await this.proposalModel.updateOne(
      { _id: id, status: ProposalStatus.PENDING },
      { status: ProposalStatus.WITHDRAWN },
    );
    if (withdrawn.modifiedCount !== 1) {
      throw new ConflictException(this.t('proposals.proposal_not_pending'));
    }
    await this.requestModel
      .updateOne({ _id: request._id }, { $inc: { proposalsCount: -1, pendingProposalsCount: -1 } })
      .exec();

    return {
      success: true,
      message: this.i18n.t('common.proposals.withdrawn_success', {
        lang: I18nContext.current()?.lang,
      }),
    };
  }

  async accept(id: string, buyerProfileId: string) {
    const { proposal, request } = await this.loadForOwner(id, buyerProfileId, 'only_owner_accept');

    if (request.status !== RequestStatus.ACTIVE) {
      throw new BadRequestException(this.t('proposals.request_not_active'));
    }
    if (proposal.status !== ProposalStatus.PENDING) {
      throw new BadRequestException(this.t('proposals.proposal_not_pending'));
    }

    const sellerId = this.sellerIdOf(proposal);

    // Усе або нічого: друге одночасне прийняття не пройде умову статусу і відкотить свої зміни
    await this.connection.transaction(async (session) => {
      const accepted = await this.proposalModel.updateOne(
        { _id: id, status: ProposalStatus.PENDING, hiddenByModeration: { $ne: true } },
        { status: ProposalStatus.ACCEPTED },
        { session },
      );
      if (accepted.modifiedCount !== 1) {
        throw new ConflictException(this.t('proposals.proposal_not_pending'));
      }

      const others = await this.proposalModel.updateMany(
        { requestId: request._id, _id: { $ne: id }, status: ProposalStatus.PENDING },
        { status: ProposalStatus.REJECTED },
        { session },
      );

      const closed = await this.requestModel.updateOne(
        { _id: request._id, status: RequestStatus.ACTIVE },
        {
          status: RequestStatus.CLOSED,
          executorId: new Types.ObjectId(sellerId),
          $inc: {
            pendingProposalsCount: -(others.modifiedCount + 1),
            rejectedProposalsCount: others.modifiedCount,
          },
        },
        { session },
      );
      if (closed.modifiedCount !== 1) {
        throw new ConflictException(this.t('proposals.request_not_active'));
      }
    });

    await this.afterCommit(`accept ${id}`, async () => {
      await Promise.all([
        this.xpService.awardXp(buyerProfileId, 20),
        this.xpService.awardXp(sellerId, 25),
      ]);
      await Promise.all([
        this.achievementsService.checkAndUnlockAchievements(buyerProfileId),
        this.achievementsService.checkAndUnlockAchievements(sellerId),
      ]);
      await this.notifySeller(
        sellerId,
        NotificationType.PROPOSAL_ACCEPTED,
        proposal,
        request,
        `/proposal/${id}`,
      );
    });

    return { success: true, message: this.t('proposals.accepted_success') };
  }

  async reject(id: string, buyerProfileId: string) {
    const { proposal, request } = await this.loadForOwner(id, buyerProfileId, 'only_owner_reject');

    if (proposal.status !== ProposalStatus.PENDING) {
      throw new BadRequestException(this.t('proposals.proposal_not_pending'));
    }

    await this.connection.transaction(async (session) => {
      const rejected = await this.proposalModel.updateOne(
        { _id: id, status: ProposalStatus.PENDING },
        { status: ProposalStatus.REJECTED },
        { session },
      );
      if (rejected.modifiedCount !== 1) {
        throw new ConflictException(this.t('proposals.proposal_not_pending'));
      }
      await this.requestModel.updateOne(
        { _id: request._id },
        { $inc: { pendingProposalsCount: -1, rejectedProposalsCount: 1 } },
        { session },
      );
    });

    const sellerId = this.sellerIdOf(proposal);
    await this.afterCommit(`reject ${id}`, () =>
      this.notifySeller(
        sellerId,
        NotificationType.PROPOSAL_REJECTED,
        proposal,
        request,
        `/request/${request._id.toString()}`,
      ),
    );

    return { success: true, message: this.t('proposals.rejected_success') };
  }

  async complete(id: string, buyerProfileId: string) {
    const { proposal, request } = await this.loadForOwner(
      id,
      buyerProfileId,
      'only_owner_complete',
    );

    if (proposal.status !== ProposalStatus.ACCEPTED) {
      throw new BadRequestException(this.t('proposals.must_be_accepted_to_complete'));
    }

    const sellerId = this.sellerIdOf(proposal);

    // Інакше повторне натискання вдруге нарахувало б угоду в completedDeals
    await this.connection.transaction(async (session) => {
      await this.moveDeal(session, id, request._id, {
        proposal: [ProposalStatus.ACCEPTED, ProposalStatus.COMPLETED],
        request: [RequestStatus.CLOSED, RequestStatus.COMPLETED],
        errorKey: 'proposals.must_be_accepted_to_complete',
      });
      await this.profileModel.updateMany(
        { _id: { $in: [new Types.ObjectId(buyerProfileId), new Types.ObjectId(sellerId)] } },
        { $inc: { completedDeals: 1 } },
        { session },
      );
    });

    await this.afterCommit(`complete ${id}`, async () => {
      await Promise.all([
        this.xpService.awardXp(buyerProfileId, 30),
        this.xpService.awardXp(sellerId, 50),
      ]);
      await Promise.all([
        this.achievementsService.checkAndUnlockAchievements(buyerProfileId),
        this.achievementsService.checkAndUnlockAchievements(sellerId),
      ]);
    });

    return { success: true, message: this.t('proposals.completed_success') };
  }

  async cancel(id: string, buyerProfileId: string) {
    const { proposal, request } = await this.loadForOwner(id, buyerProfileId, 'only_owner_reject');

    if (proposal.status !== ProposalStatus.ACCEPTED) {
      throw new BadRequestException(this.t('proposals.must_be_accepted_to_cancel'));
    }

    await this.connection.transaction(async (session) => {
      await this.moveDeal(session, id, request._id, {
        proposal: [ProposalStatus.ACCEPTED, ProposalStatus.REJECTED],
        request: [RequestStatus.CLOSED, RequestStatus.ACTIVE],
        errorKey: 'proposals.must_be_accepted_to_cancel',
        requestUpdate: { $inc: { rejectedProposalsCount: 1 }, $unset: { executorId: '' } },
      });
    });

    const sellerId = this.sellerIdOf(proposal);
    await this.afterCommit(`cancel ${id}`, () =>
      this.notifySeller(
        sellerId,
        NotificationType.PROPOSAL_CANCELLED,
        proposal,
        request,
        `/request/${request._id.toString()}`,
      ),
    );

    return { success: true, message: this.t('proposals.cancelled_success') };
  }

  /** Пропозиція і її запит; 404, якщо чогось немає, 403, якщо запит не цього покупця. */
  private async loadForOwner(id: string, buyerProfileId: string, forbiddenKey: string) {
    const proposal = await this.findOne(id);
    const request = await this.requestModel.findById(proposal.requestId).exec();
    if (!request) {
      throw new NotFoundException(this.t('proposals.request_not_found_short'));
    }
    if (request.buyerId.toString() !== buyerProfileId) {
      throw new ForbiddenException(this.t(`proposals.${forbiddenKey}`));
    }
    return { proposal, request };
  }

  /** Переводить пропозицію і запит зі статусу в статус лише разом і лише з очікуваних статусів. */
  private async moveDeal(
    session: ClientSession,
    proposalId: string,
    requestId: Types.ObjectId,
    step: {
      proposal: [ProposalStatus, ProposalStatus];
      request: [RequestStatus, RequestStatus];
      errorKey: string;
      requestUpdate?: Record<string, unknown>;
    },
  ) {
    const [proposalFrom, proposalTo] = step.proposal;
    const [requestFrom, requestTo] = step.request;

    const proposalMoved = await this.proposalModel.updateOne(
      { _id: proposalId, status: proposalFrom },
      { status: proposalTo },
      { session },
    );
    const requestMoved = await this.requestModel.updateOne(
      { _id: requestId, status: requestFrom },
      { status: requestTo, ...step.requestUpdate },
      { session },
    );
    if (proposalMoved.modifiedCount !== 1 || requestMoved.modifiedCount !== 1) {
      throw new ConflictException(this.t(step.errorKey));
    }
  }

  /** Побічні дії після збереження угоди: їхня помилка не повинна повертати клієнту 500. */
  private async afterCommit(label: string, work: () => Promise<unknown>) {
    try {
      await work();
    } catch (error) {
      this.logger.error(`Side effects failed after ${label}`, error as Error);
    }
  }

  private async notifySeller(
    sellerId: string,
    type: NotificationType,
    proposal: ProposalDocument,
    request: RequestDocument,
    link: string,
  ) {
    const seller = await this.profileModel.findById(sellerId).exec();
    if (!seller) return;
    await this.notificationsService.dispatch({
      type,
      accountId: seller.accountId.toString(),
      profileId: seller._id.toString(),
      metadata: {
        requestId: request._id.toString(),
        proposalId: proposal._id.toString(),
        requestTitle: request.title,
      },
      link,
      details: { proposal: summarizeProposal(proposal) },
    });
  }

  private sellerIdOf(proposal: ProposalDocument): string {
    const seller = proposal.sellerId as unknown as { _id?: Types.ObjectId } | Types.ObjectId;
    return seller instanceof Types.ObjectId
      ? seller.toString()
      : (seller?._id ?? (seller as Types.ObjectId)).toString();
  }

  private t(key: string, args?: Record<string, unknown>): string {
    return this.i18n.t(`common.${key}`, { lang: I18nContext.current()?.lang, args });
  }

  private hasContactChannels(contacts: Profile['contacts'] | null | undefined): boolean {
    if (!contacts) {
      return false;
    }

    return Object.values(contacts).some(
      (value) => typeof value === 'string' && value.trim().length > 0,
    );
  }
}
