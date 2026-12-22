import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Account, AccountDocument } from '../../database/schemas/account.schema';
import { Profile, ProfileDocument, ProfileType } from '../../database/schemas/profile.schema';
import { UpdateUserDto } from './dto/update-user.dto';
import { CreateProfileDto } from './dto/create-profile.dto';
import { GetUsersDto } from './dto/get-users.dto';
import { PaginationUtil } from '../../common/utils/pagination.util';
import {
  toOwnAccount,
  toPublicAccount,
  toPublicProfile,
} from '../../common/utils/account-view.util';
import { requestLocale } from '../../common/utils/locale.util';
import {
  HIDDEN_PROFILE_FIELDS,
  HIDDEN_PROPOSAL_FIELDS,
  HIDDEN_REQUEST_FIELDS,
  publicRequestStatusFilter,
} from '../../common/utils/public-fields';
import { AchievementsService } from '../achievements/achievements.service';
import { Request, RequestDocument, RequestStatus } from '../../database/schemas/request.schema';
import { Proposal, ProposalDocument, ProposalStatus } from '../../database/schemas/proposal.schema';
import { Review, ReviewDocument } from '../../database/schemas/review.schema';
import { ContactChannel } from '../../database/enums/contact-channel.enum';
import { ALLOWED_CONTACTS } from '../../database/constants/profile-contacts.constant';
import { UpdateContactsDto } from './dto/update-contacts.dto';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(Account.name) private accountModel: Model<AccountDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Request.name) private requestModel: Model<RequestDocument>,
    @InjectModel(Proposal.name) private proposalModel: Model<ProposalDocument>,
    @InjectModel(Review.name) private reviewModel: Model<ReviewDocument>,
    private achievementsService: AchievementsService,
  ) {}

  async findAccountById(id: string): Promise<AccountDocument | null> {
    return this.accountModel.findById(id).exec();
  }

  async findProfileById(id: string): Promise<ProfileDocument | null> {
    return this.profileModel.findById(id).exec();
  }

  /** Публічні дані за ID акаунта або профілю. Доступно без входу, тож без email і службових полів. */
  async findOnePublic(id: string) {
    const account = await this.accountModel.findById(id).exec();
    if (account) {
      const profiles = await this.profileModel.find({ accountId: account._id }).exec();
      return {
        account: toPublicAccount(account),
        profiles: profiles.map((profile) => toPublicProfile(profile, account._id)),
      };
    }

    const profile = await this.profileModel.findById(id).exec();
    const owner = profile ? await this.accountModel.findById(profile.accountId).exec() : null;
    if (!profile || !owner) {
      throw new NotFoundException(`Account or profile with ID ${id} not found`);
    }
    return { account: toPublicAccount(owner), profile: toPublicProfile(profile, owner._id) };
  }

  async findByEmail(email: string): Promise<AccountDocument | null> {
    // eslint-disable-next-line
    return (await this.accountModel.findOne({ email }).exec()) as any;
  }

  async findMe(accountId: string, profileId: string) {
    const account = await this.accountModel.findById(accountId).lean<Account>().exec();
    if (!account) {
      throw new NotFoundException('Account not found');
    }
    const profile = await this.profileModel
      .findOne({ _id: profileId, accountId: account._id })
      .lean<Profile>()
      .exec();
    if (!profile) {
      throw new NotFoundException('Profile not found');
    }

    // Сайт запитує /users/me під час кожного відкриття: так зміна мови доходить до пошти й Telegram
    const locale = requestLocale();
    if (locale && account.locale !== locale) {
      await this.accountModel.updateOne({ _id: account._id }, { locale }).exec();
    }

    return {
      account: toOwnAccount(account),
      profile,
    };
  }

  async findProfile(profileId: string) {
    const profile = await this.profileModel
      .findById(profileId)
      .select(HIDDEN_PROFILE_FIELDS)
      .lean<Profile>()
      .exec();
    if (!profile) {
      throw new NotFoundException('Profile not found');
    }
    return profile;
  }

  async findProfilesByAccountId(accountId: string): Promise<Profile[]> {
    return (await this.profileModel
      .find({ accountId: new Types.ObjectId(accountId) })
      .lean<Profile>()
      .exec()) as unknown as Profile[];
  }

  async createProfile(
    accountId: string,
    createProfileDto: CreateProfileDto,
  ): Promise<ProfileDocument> {
    const { type, name, lastName } = createProfileDto;

    const existingProfile = await this.profileModel
      .findOne({ accountId: new Types.ObjectId(accountId), type })
      .exec();

    if (existingProfile) {
      throw new ConflictException(`Profile of type ${type} already exists for this account`);
    }

    const profile = await this.profileModel.create({
      accountId: new Types.ObjectId(accountId),
      type,
      name,
      lastName,
      rating: 0,
      reviewsCount: 0,
      completedDeals: 0,
      xp: 0,
      memberSince: new Date(),
      isVerified: false,
    });

    return profile;
  }

  async updateMe(accountId: string, profileId: string, updateUserDto: UpdateUserDto) {
    const account = await this.accountModel.findById(accountId).exec();
    if (!account) {
      throw new NotFoundException('Account not found');
    }

    // Find the specific profile being updated
    const currentProfile = await this.profileModel
      .findOne({ _id: profileId, accountId: account._id })
      .exec();
    if (!currentProfile) {
      throw new NotFoundException('Profile not found');
    }

    if (updateUserDto.name !== undefined) currentProfile.name = updateUserDto.name;
    if (updateUserDto.lastName !== undefined) currentProfile.lastName = updateUserDto.lastName;

    // Update avatar on the specific profile
    if (updateUserDto.avatar !== undefined) {
      // Тут аватар можна лише прибрати: новий ставить POST /upload/avatar, щоб у профіль
      // не потрапило чуже чи стороннє посилання
      if (!updateUserDto.avatar) {
        currentProfile.avatar = null as unknown as string;
      } else if (updateUserDto.avatar !== currentProfile.avatar) {
        throw new BadRequestException('Avatar can only be changed by uploading a file');
      }
    }

    if (updateUserDto.location !== undefined) {
      const profiles = await this.profileModel.find({ accountId: account._id }).exec();
      for (const p of profiles) {
        p.location = updateUserDto.location;
        if (p._id.equals(currentProfile._id)) p.avatar = currentProfile.avatar;
        if (updateUserDto.name !== undefined) p.name = updateUserDto.name;
        if (updateUserDto.lastName !== undefined) p.lastName = updateUserDto.lastName;
        await p.save();
      }
    } else {
      // If location wasn't updated, we still need to save the profile if avatar, name or lastName changed
      if (
        updateUserDto.avatar !== undefined ||
        updateUserDto.name !== undefined ||
        updateUserDto.lastName !== undefined
      ) {
        await currentProfile.save();
      }
    }

    await account.save();

    return {
      account: toOwnAccount(account),
      profile: currentProfile,
    };
  }

  /** Ставить аватар, щойно завантажений власником профілю. */
  async setAvatar(accountId: string, profileId: string, url: string): Promise<void> {
    const result = await this.profileModel
      .updateOne({ _id: profileId, accountId: new Types.ObjectId(accountId) }, { avatar: url })
      .exec();
    if (result.matchedCount === 0) {
      throw new NotFoundException('Profile not found');
    }
  }

  async getProfileStats(profileId: string) {
    const profile = await this.profileModel.findById(profileId).exec();
    if (!profile) {
      throw new NotFoundException(`Profile with ID ${profileId} not found`);
    }

    const isBuyer = profile.type === ProfileType.BUYER;
    const totalRequestsPromise = isBuyer
      ? this.requestModel.countDocuments({ buyerId: new Types.ObjectId(profileId) }).exec()
      : Promise.resolve(0);
    const totalProposalsPromise = !isBuyer
      ? this.proposalModel.countDocuments({ sellerId: new Types.ObjectId(profileId) }).exec()
      : Promise.resolve(0);
    const acceptedProposalsPromise = !isBuyer
      ? this.proposalModel
          .countDocuments({
            sellerId: new Types.ObjectId(profileId),
            status: ProposalStatus.ACCEPTED,
          })
          .exec()
      : Promise.resolve(0);

    const [totalRequests, totalProposals, acceptedProposals] = await Promise.all([
      totalRequestsPromise,
      totalProposalsPromise,
      acceptedProposalsPromise,
    ]);

    let totalEarned = 0;
    let totalSpent = 0;
    if (profile.type === ProfileType.SELLER) {
      const earned = await this.proposalModel
        .aggregate([
          { $match: { sellerId: new Types.ObjectId(profileId), status: 'completed' } },
          { $group: { _id: null, total: { $sum: '$price' } } },
        ])
        .exec();
      totalEarned = (earned[0] as { total: number })?.total ?? 0;
    }
    if (profile.type === ProfileType.BUYER) {
      const spent = await this.proposalModel
        .aggregate([
          {
            $lookup: {
              from: 'requests',
              localField: 'requestId',
              foreignField: '_id',
              as: 'request',
            },
          },
          { $unwind: '$request' },
          { $match: { 'request.buyerId': new Types.ObjectId(profileId), status: 'completed' } },
          { $group: { _id: null, total: { $sum: '$price' } } },
        ])
        .exec();
      totalSpent = (spent[0] as { total: number })?.total ?? 0;
    }

    return {
      totalRequests: isBuyer ? totalRequests : 0,
      totalProposals: isBuyer ? 0 : totalProposals,
      acceptedProposals: isBuyer ? 0 : acceptedProposals,
      completedDeals: profile.completedDeals,
      averageRating: profile.rating,
      totalEarned,
      totalSpent,
    };
  }

  async getProfileAchievements(profileId: string) {
    return this.achievementsService.getUserAchievements(profileId);
  }

  async findAll(dto: GetUsersDto) {
    const page = PaginationUtil.normalizePage(dto.page);
    const pageSize = PaginationUtil.normalizePageSize(dto.pageSize);
    const skip = PaginationUtil.getSkip(page, pageSize);

    const query: Record<string, unknown> = {};
    if (dto.role) {
      query.type = dto.role;
    }

    const profileQuery = query as { type?: ProfileType };
    // eslint-disable-next-line
    const results = (await (this.profileModel.find(profileQuery) as any)
      .populate('accountId', 'email')
      .skip(skip)
      .limit(pageSize)
      .lean()
      .exec()) as unknown as (Profile & {
      accountId: { _id: Types.ObjectId; email: string };
    })[];

    const count = await this.profileModel.countDocuments(profileQuery).exec();

    return PaginationUtil.createPaginationResult(
      results.map((p) => ({
        id: p._id.toString(),
        type: p.type,
        rating: p.rating,
        xp: p.xp,
        completedDeals: p.completedDeals,
        accountId: p.accountId,
        name: p.name,
        lastName: p.lastName,
        avatar: p.avatar,
      })),
      count,
      page,
      pageSize,
      '/api/users',
      dto,
    );
  }

  async getProfileRequests(profileId: string, status?: string) {
    // Публічний ендпоінт: запити на модерації та відхилені не показуються
    const query: Record<string, unknown> = {
      buyerId: new Types.ObjectId(profileId),
      status: publicRequestStatusFilter(status as RequestStatus | undefined),
    };
    const results = await this.requestModel
      .find(query)
      .select(HIDDEN_REQUEST_FIELDS)
      .sort({ createdAt: -1 })
      .exec();
    const count = await this.requestModel.countDocuments(query).exec();
    return { count, results };
  }

  async getProfileProposals(profileId: string, status?: string) {
    // Публічний ендпоінт: приховані модератором пропозиції не показуються
    const query: Record<string, unknown> = {
      sellerId: new Types.ObjectId(profileId),
      hiddenByModeration: { $ne: true },
    };
    if (status) {
      query.status = status;
    }
    const results = await this.proposalModel
      .find(query)
      .select(HIDDEN_PROPOSAL_FIELDS)
      .populate('requestId', 'title')
      .sort({ createdAt: -1 })
      .exec();
    const count = await this.proposalModel.countDocuments(query).exec();
    return { count, results };
  }

  async getProfileReviews(profileId: string) {
    const results = await this.reviewModel
      .find({ targetProfileId: new Types.ObjectId(profileId) })
      .populate({ path: 'authorProfileId', select: 'avatar name lastName' })
      .sort({ createdAt: -1 })
      .exec();
    const count = await this.reviewModel
      .countDocuments({ targetProfileId: new Types.ObjectId(profileId) })
      .exec();
    return { count, results };
  }

  async getProfileContacts(profileId: string) {
    const profile = await this.profileModel.findById(profileId).exec();
    if (!profile) {
      throw new NotFoundException(`Profile with ID ${profileId} not found`);
    }
    return profile.contacts || {};
  }

  async updateProfileContacts(
    profileId: string,
    updateContactsDto: UpdateContactsDto,
    userId: string,
  ) {
    const profile = await this.profileModel
      .findOne({
        _id: new Types.ObjectId(profileId),
        accountId: new Types.ObjectId(userId),
      })
      .exec();

    if (!profile) {
      throw new NotFoundException('Profile not found or does not belong to your account');
    }

    const allowedChannels = ALLOWED_CONTACTS[profile.type] || [];
    const newContacts = { ...(profile.contacts || {}) };

    for (const [key, value] of Object.entries(updateContactsDto)) {
      if (value !== undefined) {
        if (!allowedChannels.includes(key as ContactChannel)) {
          throw new BadRequestException(
            `Contact channel '${key}' is not allowed for profile type '${profile.type}'`,
          );
        }
        if (value === null || value === '') {
          delete newContacts[key as ContactChannel];
        } else {
          newContacts[key as ContactChannel] = value;
        }
      }
    }

    profile.contacts = newContacts;
    return profile.save();
  }
}
