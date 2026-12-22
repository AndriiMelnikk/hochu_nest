import {
  Injectable,
  Logger,
  UnauthorizedException,
  ConflictException,
  BadRequestException,
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { I18nContext, I18nService } from 'nestjs-i18n';
import { requestLocale } from '../../common/utils/locale.util';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import type { TokenPayload } from 'google-auth-library';
import { Account, AccountDocument } from '../../database/schemas/account.schema';
import { Profile, ProfileDocument, ProfileType } from '../../database/schemas/profile.schema';
import { RefreshToken, RefreshTokenDocument } from '../../database/schemas/refresh-token.schema';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { AuthResponseDto } from './dto/auth-response.dto';
import { TokenResponseDto } from './dto/token-response.dto';
import { LogoutResponseDto } from './dto/logout-response.dto';
import { TokenPairDto } from './dto/token-pair.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { MailService } from '../mail/mail.service';
import { toOwnAccount } from '../../common/utils/account-view.util';

export interface GoogleUser {
  googleId: string;
  email: string;
  name: string;
  lastName?: string;
  avatar?: string;
}

/** У базі лежить лише хеш refresh-токена: витік бази не дає готових сесій. */
function hashRefreshToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Порівнюємо з ним, коли акаунта немає, щоб час відповіді не видавав, чи існує email. */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('timing-equalizer', 10);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectModel(Account.name) private accountModel: Model<AccountDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(RefreshToken.name)
    private refreshTokenModel: Model<RefreshTokenDocument>,
    private jwtService: JwtService,
    private configService: ConfigService,
    private readonly i18n: I18nService,
    private mailService: MailService,
  ) {}

  async register(registerDto: RegisterDto): Promise<AuthResponseDto> {
    const { email, password, name, lastName, type } = registerDto;

    const existingAccount = await this.accountModel.findOne({ email }).exec();
    if (existingAccount) {
      throw new ConflictException(
        this.i18n.t('common.auth.user_exists', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    let account: AccountDocument;
    try {
      account = await this.accountModel.create({ email, password: hashedPassword });
    } catch (error) {
      // Дві одночасні реєстрації з одним email: другу відхиляє унікальний індекс
      if ((error as { code?: number }).code === 11000) {
        throw new ConflictException(
          this.i18n.t('common.auth.user_exists', { lang: I18nContext.current()?.lang }),
        );
      }
      throw error;
    }

    const now = new Date();
    const profileType = type || ProfileType.BUYER;

    const profile = await this.profileModel.create({
      accountId: account._id,
      name,
      lastName,
      type: profileType,
      rating: 0,
      reviewsCount: 0,
      completedDeals: 0,
      xp: 0,
      memberSince: now,
      isVerified: false,
    });

    const defaultProfileId = profile._id;

    const tokens = await this.generateTokens(account._id.toString(), defaultProfileId.toString());

    const profiles = await this.profileModel
      .find({ accountId: account._id })
      .lean<Profile[]>()
      .exec();
    await this.rememberLocale(account._id);
    return {
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      account: toOwnAccount(account),
      profiles: profiles.map((p) => ({
        id: (p as { _id: Types.ObjectId })._id.toString(),
        name: (p as { name: string }).name,
        lastName: (p as { lastName?: string }).lastName,
        type: (p as { type: string }).type,
        rating: (p as { rating: number }).rating,
        xp: (p as { xp: number }).xp,
        completedDeals: (p as { completedDeals: number }).completedDeals,
      })),
      currentProfileId: defaultProfileId.toString(),
    };
  }

  async login(loginDto: LoginDto): Promise<AuthResponseDto> {
    const { email, password } = loginDto;

    const account = await this.accountModel.findOne({ email }).exec();

    const isPasswordValid = await bcrypt.compare(
      password,
      account?.password ?? DUMMY_PASSWORD_HASH,
    );
    if (!account || !account.password || !isPasswordValid) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.invalid_credentials', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    let profile = await this.profileModel
      .findOne({ accountId: account._id, type: ProfileType.BUYER })
      .exec();

    if (!profile) {
      profile = await this.profileModel.findOne({ accountId: account._id }).exec();
    }

    if (!profile) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.profile_not_found', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    if (profile.isBlocked && (!profile.blockedUntil || profile.blockedUntil > new Date())) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.user_blocked', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const defaultProfileId = profile._id;

    const tokens = await this.generateTokens(account._id.toString(), defaultProfileId.toString());

    const profiles = await this.profileModel
      .find({ accountId: account._id })
      .lean<Profile[]>()
      .exec();
    await this.rememberLocale(account._id);
    return {
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      account: toOwnAccount(account),
      profiles: profiles.map((p) => ({
        id: (p as { _id: Types.ObjectId })._id.toString(),
        name: (p as { name: string }).name,
        lastName: (p as { lastName?: string }).lastName,
        type: (p as { type: string }).type,
        rating: (p as { rating: number }).rating,
        xp: (p as { xp: number }).xp,
        completedDeals: (p as { completedDeals: number }).completedDeals,
      })),
      currentProfileId: defaultProfileId.toString(),
    };
  }

  async googleLogin(googleUser: GoogleUser): Promise<AuthResponseDto> {
    const { googleId, email, name, lastName, avatar } = googleUser;

    // Workaround for TS "union type too complex" with mongoose generics.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const accountModel: any = this.accountModel;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const profileModel: any = this.profileModel;
    let account = (await accountModel
      .findOne({ $or: [{ googleId }, { email }] })
      .exec()) as AccountDocument | null;

    if (account && !account.googleId) {
      // Пошту при реєстрації паролем ніхто не підтверджував: цей пароль міг задати сторонній,
      // щоб дочекатися входу власника через Google. Тому прив'язка скидає пароль і всі сесії;
      // власник за потреби задасть новий через «Забули пароль».
      account.googleId = googleId;
      account.password = undefined;
      await account.save();
      await this.revokeSessions(account._id);
    }

    let isNewAccount = false;
    if (!account) {
      isNewAccount = true;
      account = (await accountModel.create({
        email,
        googleId,
      })) as AccountDocument;
    }

    let profile = (await profileModel
      .findOne({ accountId: account._id, type: ProfileType.BUYER })
      .exec()) as ProfileDocument | null;

    if (!profile) {
      profile = (await profileModel
        .findOne({ accountId: account._id })
        .exec()) as ProfileDocument | null;
    }

    if (!profile) {
      const now = new Date();
      profile = (await profileModel.create({
        accountId: account._id,
        name,
        lastName,
        avatar,
        type: ProfileType.BUYER,
        rating: 0,
        reviewsCount: 0,
        completedDeals: 0,
        xp: 0,
        memberSince: now,
        isVerified: false,
      })) as ProfileDocument;
    } else if (isNewAccount || (!profile.avatar && avatar)) {
      if (avatar && !profile.avatar) {
        profile.avatar = avatar;
        await profile.save();
      }
    }

    if (profile.isBlocked && (!profile.blockedUntil || profile.blockedUntil > new Date())) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.user_blocked', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const defaultProfileId = profile._id;
    const tokens = await this.generateTokens(account._id.toString(), defaultProfileId.toString());

    const profiles = await this.profileModel
      .find({ accountId: account._id })
      .lean<Profile[]>()
      .exec();

    await this.rememberLocale(account._id);
    return {
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      account: toOwnAccount(account),
      profiles: profiles.map((p) => ({
        id: (p as { _id: Types.ObjectId })._id.toString(),
        name: (p as { name: string }).name,
        lastName: (p as { lastName?: string }).lastName,
        type: (p as { type: string }).type,
        rating: (p as { rating: number }).rating,
        xp: (p as { xp: number }).xp,
        completedDeals: (p as { completedDeals: number }).completedDeals,
      })),
      currentProfileId: defaultProfileId.toString(),
    };
  }

  async googleTokenLogin(idToken: string): Promise<AuthResponseDto> {
    const clientIds = this.getGoogleClientIds();
    const client = new OAuth2Client(clientIds[0]);
    let payload: TokenPayload | undefined;

    try {
      const ticket = await client.verifyIdToken({
        idToken,
        audience: clientIds,
      });
      payload = ticket.getPayload();
    } catch {
      throw this.invalidGoogleTokenException();
    }

    if (!payload?.email) {
      throw this.invalidGoogleTokenException();
    }

    if (!payload.email_verified) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.google_email_not_verified', {
          lang: I18nContext.current()?.lang,
          defaultValue: 'Google email is not verified',
        }),
      );
    }

    return this.googleLogin({
      googleId: payload.sub,
      email: payload.email,
      name: payload.given_name ?? payload.name ?? '',
      lastName: payload.family_name,
      avatar: payload.picture,
    });
  }

  async switchProfile(accountId: string, profileId: string): Promise<AuthResponseDto> {
    const account = await this.accountModel.findById(accountId).exec();
    if (!account) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.user_not_found', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const profile = await this.profileModel
      .findOne({ _id: new Types.ObjectId(profileId), accountId: new Types.ObjectId(accountId) })
      .exec();
    if (!profile) {
      throw new BadRequestException(
        this.i18n.t('common.auth.profile_not_found', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const tokens = await this.generateTokens(accountId, profileId);
    const profiles = await this.profileModel
      .find({ accountId: account._id })
      .lean<Profile[]>()
      .exec();

    await this.rememberLocale(account._id);
    return {
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      account: toOwnAccount(account),
      profiles: profiles.map((p) => ({
        id: (p as { _id: Types.ObjectId })._id.toString(),
        name: (p as { name: string }).name,
        lastName: (p as { lastName?: string }).lastName,
        type: (p as { type: string }).type,
        rating: (p as { rating: number }).rating,
        xp: (p as { xp: number }).xp,
        completedDeals: (p as { completedDeals: number }).completedDeals,
      })),
      currentProfileId: profileId,
    };
  }

  async refreshToken(refreshToken: string): Promise<TokenResponseDto> {
    // Забираємо токен одним запитом: два паралельні оновлення не отримають дві пари
    const tokenDoc = await this.refreshTokenModel
      .findOneAndDelete({ token: { $in: this.storedForms(refreshToken) } })
      .exec();

    if (!tokenDoc || tokenDoc.expiresAt < new Date()) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.invalid_token', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const accountId = (tokenDoc as { accountId: Types.ObjectId }).accountId?.toString();
    const account = await this.accountModel.findById(accountId).exec();
    if (!account) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.user_not_found', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    let profileId: string | undefined = (
      tokenDoc as { profileId?: Types.ObjectId | null }
    ).profileId?.toString();

    if (!profileId) {
      const buyerProfile = await this.profileModel
        .findOne({ accountId: account._id, type: ProfileType.BUYER })
        .exec();
      if (buyerProfile) {
        profileId = buyerProfile._id.toString();
      }
    }

    if (!profileId) {
      const anyProfile = await this.profileModel.findOne({ accountId: account._id }).exec();
      if (anyProfile) {
        profileId = anyProfile._id.toString();
      }
    }

    if (profileId) {
      const profile = await this.profileModel.findById(profileId).exec();
      if (
        profile &&
        profile.isBlocked &&
        (!profile.blockedUntil || profile.blockedUntil > new Date())
      ) {
        throw new UnauthorizedException(
          this.i18n.t('common.auth.user_blocked', {
            lang: I18nContext.current()?.lang,
          }),
        );
      }
    }

    const tokens = await this.generateTokens(accountId, profileId ?? undefined);

    if (profileId) {
      const profile = await this.profileModel.findById(profileId).exec();
      if (
        profile &&
        profile.isBlocked &&
        (!profile.blockedUntil || profile.blockedUntil > new Date())
      ) {
        throw new UnauthorizedException(
          this.i18n.t('common.auth.user_blocked', {
            lang: I18nContext.current()?.lang,
          }),
        );
      }
    }

    return {
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
    };
  }

  async logout(accountId: string, refreshToken?: string): Promise<LogoutResponseDto> {
    if (refreshToken) {
      await this.refreshTokenModel
        .deleteOne({
          token: { $in: this.storedForms(refreshToken) },
          accountId: new Types.ObjectId(accountId),
        })
        .exec();
    }
    return { success: true };
  }

  async changePassword(
    accountId: string,
    changePasswordDto: ChangePasswordDto,
    profileId?: string,
  ): Promise<TokenResponseDto> {
    const { oldPassword, newPassword } = changePasswordDto;
    const account = await this.accountModel.findById(accountId).exec();

    if (!account) {
      throw new NotFoundException(
        this.i18n.t('common.auth.user_not_found', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    if (!account.password) {
      throw new BadRequestException(
        this.i18n.t('common.auth.google_no_password', {
          lang: I18nContext.current()?.lang,
          defaultValue: 'Cannot change password for Google-authenticated account',
        }),
      );
    }

    const isPasswordValid = await bcrypt.compare(oldPassword, account.password);
    if (!isPasswordValid) {
      throw new UnauthorizedException(
        this.i18n.t('common.auth.invalid_password', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    account.password = hashedPassword;
    await account.save();

    // Усі інші пристрої виходять; цей отримує нову пару токенів
    await this.revokeSessions(account._id);
    const tokens = await this.generateTokens(accountId, profileId);
    return { access_token: tokens.accessToken, refresh_token: tokens.refreshToken };
  }

  async forgotPassword(forgotPasswordDto: ForgotPasswordDto): Promise<void> {
    const { email } = forgotPasswordDto;
    const account = await this.accountModel.findOne({ email }).exec();

    if (!account) {
      // Don't reveal if user exists
      return;
    }

    const token = crypto.randomBytes(32).toString('hex');
    account.resetPasswordToken = token;
    account.resetPasswordExpires = new Date(Date.now() + 3600000); // 1 hour

    await account.save();
    const lang = I18nContext.current()?.lang ?? 'uk';
    // Не чекаємо на пошту: інакше час відповіді видає, чи зареєстрований email
    void this.mailService
      .sendPasswordResetEmail(email, token, lang)
      .catch((error: Error) =>
        this.logger.error(`Failed to send a password reset email: ${error.message}`),
      );
  }

  async resetPassword(resetPasswordDto: ResetPasswordDto): Promise<void> {
    const { token, newPassword } = resetPasswordDto;
    const account = await this.accountModel
      .findOne({
        resetPasswordToken: token,
        resetPasswordExpires: { $gt: new Date() },
      })
      .select('+resetPasswordToken +resetPasswordExpires')
      .exec();

    if (!account) {
      throw new BadRequestException(
        this.i18n.t('common.auth.invalid_reset_token', {
          lang: I18nContext.current()?.lang,
        }),
      );
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    account.password = hashedPassword;
    account.resetPasswordToken = undefined;
    account.resetPasswordExpires = undefined;

    await account.save();
    await this.revokeSessions(account._id);
  }

  /** Завершує всі сесії акаунта: після зміни чи скидання пароля старі токени не діють. */
  private async revokeSessions(accountId: Types.ObjectId): Promise<void> {
    await this.refreshTokenModel.deleteMany({ accountId }).exec();
  }

  /** Хеш токена і сам токен: записи, створені до переходу на хеші, діють до свого терміну. */
  private storedForms(refreshToken: string): string[] {
    return [hashRefreshToken(refreshToken), refreshToken];
  }

  /** Запам'ятовує мову інтерфейсу: нею підуть пошта й Telegram, навіть коли дію зробив хтось інший. */
  private async rememberLocale(accountId: Types.ObjectId): Promise<void> {
    const locale = requestLocale();
    if (!locale) return;
    await this.accountModel
      .updateOne({ _id: accountId, locale: { $ne: locale } }, { locale })
      .exec();
  }

  private async generateTokens(
    accountId: string,
    profileId?: string,
  ): Promise<TokenPairDto & { profileId?: string }> {
    const payload: { sub: string; profileId?: string } = { sub: accountId };
    if (profileId) {
      payload.profileId = profileId;
    }

    const expiresIn = this.configService.get<string>('jwt.expiresIn') || '1h';
    const refreshSecret = this.configService.get<string>('jwt.refreshSecret');
    const refreshExpiresIn = this.configService.get<string>('jwt.refreshExpiresIn') || '7d';

    if (!refreshSecret) {
      throw new Error('JWT refresh secret is not configured');
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const accessToken = this.jwtService.sign(payload as any, { expiresIn: expiresIn as any });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const refreshToken = this.jwtService.sign(payload as any, {
      secret: refreshSecret,
      expiresIn: refreshExpiresIn as any,
      // Без jti два входи за одну секунду давали однаковий токен і 500 на унікальному індексі
      jwtid: crypto.randomUUID(),
    });

    const expiresAt = this.calculateExpirationDate(refreshExpiresIn);

    const refreshTokenDoc = new this.refreshTokenModel({
      accountId: new Types.ObjectId(accountId),
      profileId: profileId ? new Types.ObjectId(profileId) : null,
      token: hashRefreshToken(refreshToken),
      expiresAt,
    });
    await refreshTokenDoc.save();

    return { accessToken, refreshToken };
  }

  private calculateExpirationDate(expiresIn: string | undefined): Date {
    if (!expiresIn) {
      return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    }
    const now = new Date();
    const match = expiresIn.match(/(\d+)([dhm])/);
    if (!match) {
      return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    }

    const value = parseInt(match[1], 10);
    const unit = match[2];

    switch (unit) {
      case 'd':
        return new Date(now.getTime() + value * 24 * 60 * 60 * 1000);
      case 'h':
        return new Date(now.getTime() + value * 60 * 60 * 1000);
      case 'm':
        return new Date(now.getTime() + value * 60 * 1000);
      default:
        return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    }
  }

  private getGoogleClientIds(): string[] {
    const clientIds = this.configService.get<string[]>('google.clientIds') ?? [];
    if (!clientIds.length) {
      throw new InternalServerErrorException(
        this.i18n.t('common.auth.google_not_configured', {
          lang: I18nContext.current()?.lang,
          defaultValue: 'Google authentication is not configured',
        }),
      );
    }
    return clientIds;
  }

  private invalidGoogleTokenException(): UnauthorizedException {
    return new UnauthorizedException(
      this.i18n.t('common.auth.invalid_google_token', {
        lang: I18nContext.current()?.lang,
        defaultValue: 'Invalid Google token',
      }),
    );
  }
}
