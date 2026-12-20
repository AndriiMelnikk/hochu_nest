import mongoose, { Connection, Model, Types } from 'mongoose';
import { Account, AccountDocument, AccountSchema } from '../../database/schemas/account.schema';
import {
  TelegramLinkToken,
  TelegramLinkTokenDocument,
  TelegramLinkTokenSchema,
} from '../../database/schemas/telegram-link-token.schema';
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
  let links: TelegramLinkService;
  let updates: TelegramUpdatesService;
  const bot = { sendMessage: jest.fn().mockResolvedValue({}) };
  const settings: Record<string, unknown> = {
    'telegram.botToken': 'token',
    'telegram.botUsername': 'shukayu_bot',
    'telegram.mode': 'webhook',
    'telegram.linkTokenTtlMinutes': 15,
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
    links = new TelegramLinkService(accounts, tokens, config as never, i18n as never);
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
});
