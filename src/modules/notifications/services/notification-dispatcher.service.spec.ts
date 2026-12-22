import { Types } from 'mongoose';
import { NotificationDispatcher } from './notification-dispatcher.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationType } from '../../../database/schemas/notification.schema';
import {
  NotificationCategory,
  NotificationChannel,
} from '../../../database/enums/notification-category.enum';
import { defaultNotificationPreferences } from '../../../database/schemas/notification-preferences.schema';

const { IN_APP, EMAIL, TELEGRAM } = NotificationChannel;

function prefs(category: NotificationCategory, enabled: boolean, channels: NotificationChannel[]) {
  const value = defaultNotificationPreferences();
  (value as unknown as Record<string, unknown>)[category] = {
    ...value[category],
    enabled,
    channels,
  };
  return value;
}

describe('NotificationDispatcher', () => {
  const accountId = new Types.ObjectId().toString();
  const profileId = new Types.ObjectId().toString();

  let account: Record<string, unknown> | null;
  let profiles: Array<{ _id: string; notificationPreferences: unknown }>;
  const profileModel = {
    findById: jest.fn((id: string) => ({
      exec: () => Promise.resolve(profiles.find((profile) => profile._id === id) ?? null),
    })),
    find: jest.fn(() => ({ select: () => ({ exec: () => Promise.resolve(profiles) }) })),
  };
  const accountModel = {
    findById: jest.fn(() => ({
      select: () => ({ lean: () => ({ exec: () => Promise.resolve(account) }) }),
    })),
  };
  const notificationModel = Object.assign(
    jest.fn().mockImplementation((data: Record<string, unknown>) => ({
      ...data,
      save: jest.fn().mockResolvedValue(data),
    })),
    { countDocuments: jest.fn(() => ({ exec: () => Promise.resolve(3) })) },
  );
  const templates = {
    build: jest.fn((type: string, _metadata: unknown, link: string, lang: string) => ({
      title: `${type}:${lang}`,
      message: 'Message',
      link: link ?? '/link',
    })),
    buildTelegram: jest.fn(() => ({ html: '<b>Card</b>', button: 'Open' })),
  };
  const delivery = { enqueue: jest.fn() };
  const gateway = { emitToAccount: jest.fn(), isAccountOnline: jest.fn() };

  const dispatcher = new NotificationDispatcher(
    profileModel as never,
    accountModel as never,
    notificationModel as never,
    new NotificationPreferencesService({} as never, {} as never),
    templates as never,
    delivery as never,
    gateway as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    account = { _id: accountId, email: 'seller@example.com', locale: 'uk' };
    profiles = [
      {
        _id: profileId,
        notificationPreferences: prefs(NotificationCategory.MY_REQUEST_ACTIVITY, true, [IN_APP]),
      },
    ];
  });

  it('sends nothing when the topic is turned off', async () => {
    profiles[0].notificationPreferences = prefs(
      NotificationCategory.MY_REQUEST_ACTIVITY,
      false,
      [],
    );
    const result = await dispatcher.dispatch({
      type: NotificationType.NEW_PROPOSAL,
      accountId,
      profileId,
    });
    expect(result).toBeNull();
    expect(notificationModel).not.toHaveBeenCalled();
    expect(delivery.enqueue).not.toHaveBeenCalled();
  });

  it('creates the in-app notification and pushes it to every open tab', async () => {
    const result = await dispatcher.dispatch({
      type: NotificationType.NEW_PROPOSAL,
      accountId,
      profileId,
    });
    expect(result).toMatchObject({ title: 'new_proposal:uk' });
    expect(gateway.emitToAccount).toHaveBeenCalledWith(accountId, 'notification:new', result);
    expect(gateway.emitToAccount).toHaveBeenCalledWith(accountId, 'notification:unread_count', {
      unreadCount: 3,
    });
    expect(delivery.enqueue).not.toHaveBeenCalled();
  });

  it('queues email and Telegram in the background when both are chosen and Telegram is linked', async () => {
    profiles[0].notificationPreferences = prefs(NotificationCategory.MY_REQUEST_ACTIVITY, true, [
      IN_APP,
      EMAIL,
      TELEGRAM,
    ]);
    account!.telegram = { chatId: '777', linkedAt: new Date() };

    await dispatcher.dispatch({ type: NotificationType.NEW_PROPOSAL, accountId, profileId });

    expect(delivery.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId,
        channels: [EMAIL, TELEGRAM],
        email: 'seller@example.com',
        telegramChatId: '777',
        lang: 'uk',
        telegram: { html: '<b>Card</b>', button: 'Open' },
      }),
    );
  });

  it('skips Telegram when the bot is not connected', async () => {
    profiles[0].notificationPreferences = prefs(NotificationCategory.MY_REQUEST_ACTIVITY, true, [
      TELEGRAM,
    ]);
    await dispatcher.dispatch({ type: NotificationType.NEW_PROPOSAL, accountId, profileId });
    expect(delivery.enqueue).not.toHaveBeenCalled();
    expect(notificationModel).not.toHaveBeenCalled();
  });

  it('uses the channels of a seller subscription instead of the general ones', async () => {
    profiles[0].notificationPreferences = prefs(NotificationCategory.NEW_REQUESTS, true, [IN_APP]);
    account!.telegram = { chatId: '777', linkedAt: new Date() };

    await dispatcher.dispatch({
      type: NotificationType.NEW_REQUEST_IN_CATEGORY,
      accountId,
      profileId,
      channels: [TELEGRAM],
    });

    expect(notificationModel).not.toHaveBeenCalled();
    expect(delivery.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ channels: [TELEGRAM] }),
    );
  });

  it('chat messages follow the settings of all the account profiles', async () => {
    profiles = [
      { _id: 'buyer', notificationPreferences: prefs(NotificationCategory.MESSAGES, false, []) },
      {
        _id: 'seller',
        notificationPreferences: prefs(NotificationCategory.MESSAGES, true, [IN_APP, EMAIL]),
      },
    ];
    await dispatcher.dispatch({ type: NotificationType.NEW_MESSAGE, accountId });
    expect(notificationModel).toHaveBeenCalled();
    expect(delivery.enqueue).toHaveBeenCalledWith(expect.objectContaining({ channels: [EMAIL] }));

    jest.clearAllMocks();
    profiles.forEach((profile) => {
      profile.notificationPreferences = prefs(NotificationCategory.MESSAGES, false, []);
    });
    expect(await dispatcher.dispatch({ type: NotificationType.NEW_MESSAGE, accountId })).toBeNull();
    expect(delivery.enqueue).not.toHaveBeenCalled();
  });

  it('writes in the language of the person who receives it', async () => {
    account!.locale = 'en';
    await dispatcher.dispatch({
      type: NotificationType.NEW_PROPOSAL,
      accountId,
      profileId,
      lang: 'uk',
    });
    expect(templates.build).toHaveBeenCalledWith(
      NotificationType.NEW_PROPOSAL,
      undefined,
      undefined,
      'en',
    );
  });
});
