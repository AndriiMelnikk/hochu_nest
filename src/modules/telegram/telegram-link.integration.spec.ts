import mongoose, { Connection, Model, Types } from 'mongoose';
import { Account, AccountDocument, AccountSchema } from '../../database/schemas/account.schema';
import {
  TelegramLinkToken,
  TelegramLinkTokenDocument,
  TelegramLinkTokenSchema,
} from '../../database/schemas/telegram-link-token.schema';
import {
  AdminUser,
  AdminUserDocument,
  AdminUserSchema,
} from '../../database/schemas/admin-user.schema';
import {
  AdminRoleEntity,
  AdminRoleDocument,
  AdminRoleSchema,
} from '../../database/schemas/admin-role.schema';
import {
  Profile,
  ProfileDocument,
  ProfileSchema,
  ProfileType,
} from '../../database/schemas/profile.schema';
import { NotificationChannel } from '../../database/enums/notification-category.enum';
import {
  RequestSubscription,
  RequestSubscriptionDocument,
  RequestSubscriptionSchema,
} from '../../database/schemas/request-subscription.schema';
import { AdminTelegramNotifier } from './admin-telegram-notifier.service';
import { TelegramApiError } from './telegram-bot.client';
import { TelegramLinkService } from './telegram-link.service';
import { TelegramUpdatesService } from './telegram-updates.service';

/**
 * Підключення Telegram на справжній MongoDB.
 * Запуск: MONGO_TEST_URI="mongodb://127.0.0.1:27027/shukayu_test?directConnection=true" npx jest telegram-link
 */
const uri = process.env.MONGO_TEST_URI;
const describeWithDb = uri ? describe : describe.skip;

describeWithDb('Telegram linking on a real MongoDB', () => {
  let connection: Connection;
  let accounts: Model<AccountDocument>;
  let tokens: Model<TelegramLinkTokenDocument>;
  let profiles: Model<ProfileDocument>;
  let subscriptions: Model<RequestSubscriptionDocument>;
  let admins: Model<AdminUserDocument>;
  let roles: Model<AdminRoleDocument>;
  let notifier: AdminTelegramNotifier;
  let links: TelegramLinkService;
  let updates: TelegramUpdatesService;
  const bot = { configured: true, sendMessage: jest.fn().mockResolvedValue({}) };
  const settings: Record<string, unknown> = {
    'telegram.botToken': 'token',
    'telegram.botUsername': 'shukayu_bot',
    'telegram.mode': 'webhook',
    'telegram.linkTokenTtlMinutes': 15,
    'app.frontendUrl': 'https://shukayu.com.ua',
  };

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(uri!, { dbName: 'shukayu_test_telegram' })
      .asPromise();
    accounts = connection.model(Account.name, AccountSchema) as unknown as Model<AccountDocument>;
    tokens = connection.model(
      TelegramLinkToken.name,
      TelegramLinkTokenSchema,
    ) as unknown as Model<TelegramLinkTokenDocument>;
    await tokens.syncIndexes();
    const config = { get: (key: string) => settings[key] };
    const i18n = { t: (key: string) => key };
    profiles = connection.model(Profile.name, ProfileSchema) as unknown as Model<ProfileDocument>;
    subscriptions = connection.model(
      RequestSubscription.name,
      RequestSubscriptionSchema,
    ) as unknown as Model<RequestSubscriptionDocument>;
    admins = connection.model(
      AdminUser.name,
      AdminUserSchema,
    ) as unknown as Model<AdminUserDocument>;
    roles = connection.model(
      AdminRoleEntity.name,
      AdminRoleSchema,
    ) as unknown as Model<AdminRoleDocument>;
    links = new TelegramLinkService(
      accounts,
      tokens,
      config as never,
      i18n as never,
      profiles,
      subscriptions,
      admins,
    );
    notifier = new AdminTelegramNotifier(
      admins,
      roles,
      bot as never,
      links,
      config as never,
      i18n as never,
    );
    updates = new TelegramUpdatesService(links, bot as never, i18n as never);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    await accounts.deleteMany({});
    await tokens.deleteMany({});
    await profiles.deleteMany({});
    await subscriptions.deleteMany({});
    await admins.deleteMany({});
    await roles.deleteMany({});
  });

  const start = (chatId: number, text: string, username = 'olena') =>
    updates.handle({
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: chatId, type: 'private' },
        from: { id: chatId, username, language_code: 'uk' },
        text,
      },
    });

  it('links the chat by the one-time code from the settings page', async () => {
    const account = await accounts.create({ email: 'olena@example.com', password: 'x' });
    const { token, deepLink, expiresAt } = await links.createLinkToken(account._id.toString());

    expect(deepLink).toBe(`https://t.me/shukayu_bot?start=${token}`);
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    // У базі лежить лише хеш коду
    expect(await tokens.countDocuments({ tokenHash: token })).toBe(0);

    await start(555, `/start ${token}`);

    const status = await links.getStatus(account._id.toString());
    expect(status).toMatchObject({
      available: true,
      linked: true,
      telegramChatId: '555',
      telegramUsername: 'olena',
    });
    expect(bot.sendMessage).toHaveBeenCalledWith(555, 'common.telegram.bot.linked');
  });

  it('a code works once, and a new code cancels the old one', async () => {
    const account = await accounts.create({ email: 'a@example.com', password: 'x' });
    const first = await links.createLinkToken(account._id.toString());
    const second = await links.createLinkToken(account._id.toString());

    await start(1, `/start ${first.token}`);
    expect(bot.sendMessage).toHaveBeenLastCalledWith(1, 'common.telegram.bot.link_invalid');

    await start(1, `/start ${second.token}`);
    await start(2, `/start ${second.token}`);
    expect(bot.sendMessage).toHaveBeenLastCalledWith(2, 'common.telegram.bot.link_invalid');
    expect((await links.getStatus(account._id.toString())).telegramChatId).toBe('1');
  });

  it('an expired code does not link', async () => {
    const account = await accounts.create({ email: 'b@example.com', password: 'x' });
    const { token } = await links.createLinkToken(account._id.toString());
    await tokens.updateMany({}, { expiresAt: new Date(Date.now() - 1000) });

    await start(3, `/start ${token}`);
    expect((await links.getStatus(account._id.toString())).linked).toBe(false);
  });

  it('one chat belongs to one account: linking again moves it', async () => {
    const first = await accounts.create({ email: 'c@example.com', password: 'x' });
    const second = await accounts.create({ email: 'd@example.com', password: 'x' });

    await start(9, `/start ${(await links.createLinkToken(first._id.toString())).token}`);
    await start(9, `/start ${(await links.createLinkToken(second._id.toString())).token}`);

    expect((await links.getStatus(first._id.toString())).linked).toBe(false);
    expect((await links.getStatus(second._id.toString())).telegramChatId).toBe('9');
  });

  it('/stop and blocking the bot disconnect the account', async () => {
    const account = await accounts.create({ email: 'e@example.com', password: 'x' });
    await start(10, `/start ${(await links.createLinkToken(account._id.toString())).token}`);

    await start(10, '/stop');
    expect((await links.getStatus(account._id.toString())).linked).toBe(false);
    expect(bot.sendMessage).toHaveBeenLastCalledWith(10, 'common.telegram.bot.unlinked');

    await start(10, `/start ${(await links.createLinkToken(account._id.toString())).token}`);
    await updates.handle({
      update_id: 2,
      my_chat_member: { chat: { id: 10, type: 'private' }, new_chat_member: { status: 'kicked' } },
    });
    expect((await links.getStatus(account._id.toString())).linked).toBe(false);
  });

  it('ignores group chats and answers other text with help', async () => {
    const account = await accounts.create({ email: 'f@example.com', password: 'x' });
    const { token } = await links.createLinkToken(account._id.toString());
    await updates.handle({
      update_id: 3,
      message: { message_id: 1, chat: { id: -100, type: 'group' }, text: `/start ${token}` },
    });
    expect(bot.sendMessage).not.toHaveBeenCalled();

    await start(11, 'привіт');
    expect(bot.sendMessage).toHaveBeenCalledWith(11, 'common.telegram.bot.help');
    expect(new Types.ObjectId(account._id)).toBeDefined();
  });

  it('cannot create a code when the bot is not set up', async () => {
    settings['telegram.mode'] = 'off';
    const account = await accounts.create({ email: 'g@example.com', password: 'x' });
    await expect(links.createLinkToken(account._id.toString())).rejects.toThrow();
    expect((await links.getStatus(account._id.toString())).available).toBe(false);
    settings['telegram.mode'] = 'webhook';
  });

  it('turns the Telegram channel on for every enabled topic once the bot is linked', async () => {
    const account = await accounts.create({ email: 'h@example.com', password: 'x' });
    const fresh = await profiles.create({
      accountId: account._id,
      type: ProfileType.BUYER,
      name: 'Олена',
    });
    const tuned = await profiles.create({
      accountId: account._id,
      type: ProfileType.SELLER,
      name: 'Олена',
      notificationPreferences: {
        reviews: {
          enabled: true,
          channels: [NotificationChannel.IN_APP, NotificationChannel.EMAIL],
        },
        messages: { enabled: false, channels: [] },
      },
    });
    const subscription = await subscriptions.create({ sellerProfileId: tuned._id });
    const paused = await subscriptions.create({ sellerProfileId: tuned._id, enabled: false });

    await start(21, `/start ${(await links.createLinkToken(account._id.toString())).token}`);

    const buyer = (await profiles.findById(fresh._id).lean().exec())!.notificationPreferences;
    expect(buyer.reviews.channels).toEqual(['in_app', 'telegram']);
    expect(buyer.my_request_activity.channels).toEqual(['in_app', 'telegram']);

    const seller = (await profiles.findById(tuned._id).lean().exec())!.notificationPreferences;
    expect(seller.reviews.channels).toEqual(['in_app', 'email', 'telegram']);
    expect(seller.new_requests.channels).toEqual(['in_app', 'telegram']);
    // Вимкнену тему підключення бота не вмикає
    expect(seller.messages).toMatchObject({ enabled: false, channels: [] });

    expect((await subscriptions.findById(subscription._id).lean().exec())!.channels).toEqual([
      'in_app',
      'telegram',
    ]);
    expect((await subscriptions.findById(paused._id).lean().exec())!.channels).toEqual(['in_app']);
  });

  describe('staff', () => {
    const summary = {
      title: 'Купити <ноутбук>',
      description: 'Для навчання',
      category: { uk: 'Електроніка' },
      budgetMin: 10000,
      budgetMax: 20000,
      location: 'Львів',
    };
    const staff = (login: string, role: string, extra: Record<string, unknown> = {}) =>
      admins.create({ login, passwordHash: 'x', role, ...extra });

    it('links the same chat to a staff account without touching the site account', async () => {
      const account = await accounts.create({ email: 'i@example.com', password: 'x' });
      const admin = await staff('boss@example.com', 'admin');
      await start(30, `/start ${(await links.createLinkToken(account._id.toString())).token}`);
      await start(30, `/start ${(await links.createAdminLinkToken(admin._id.toString())).token}`);

      expect(bot.sendMessage).toHaveBeenLastCalledWith(30, 'common.telegram.bot.admin_linked');
      expect((await links.getAdminStatus(admin._id.toString())).telegramChatId).toBe('30');
      expect((await links.getStatus(account._id.toString())).telegramChatId).toBe('30');

      await links.unlinkAdmin(admin._id.toString());
      expect((await links.getAdminStatus(admin._id.toString())).linked).toBe(false);
      expect((await links.getStatus(account._id.toString())).linked).toBe(true);
    });

    it('tells linked moderators about a request waiting for review', async () => {
      await roles.create([
        { key: 'moderator', name: 'Модератор', permissions: ['moderation.requests'] },
        { key: 'editor', name: 'Редактор', permissions: ['content.blog'] },
      ]);
      const linked = (chatId: string) => ({ telegram: { chatId, linkedAt: new Date() } });
      await staff('admin@example.com', 'admin', linked('41'));
      await staff('mod@example.com', 'moderator', linked('42'));
      await staff('editor@example.com', 'editor', linked('43'));
      await staff('off@example.com', 'moderator', { ...linked('44'), isActive: false });
      await staff('nobot@example.com', 'moderator');

      const sent = await notifier.notifyRequestPending('r1', summary);

      expect(sent).toBe(2);
      expect(bot.sendMessage.mock.calls.map(([chatId]) => chatId).sort()).toEqual(['41', '42']);
      const [, text, options] = bot.sendMessage.mock.calls[0];
      expect(text).toContain('<b>common.telegram.admin.new_request</b>');
      expect(text).toContain('<b>«Купити &lt;ноутбук&gt;»</b>');
      expect(text).toContain('Електроніка');
      expect(text).toContain('Львів');
      expect(text).toContain('Для навчання');
      expect(options.button.url).toBe(
        'https://shukayu.com.ua/admin/moderation/requests?request=r1',
      );
    });

    it('a blocked bot unlinks the moderator and never breaks the request', async () => {
      const admin = await staff('gone@example.com', 'admin', {
        telegram: { chatId: '50', linkedAt: new Date() },
      });
      bot.sendMessage.mockRejectedValueOnce(new TelegramApiError(403, 'bot was blocked'));

      await expect(notifier.notifyRequestPending('r2', summary, true)).resolves.toBe(0);
      expect((await links.getAdminStatus(admin._id.toString())).linked).toBe(false);
    });
  });
});
