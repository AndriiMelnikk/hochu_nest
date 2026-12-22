import { NotificationDeliveryService, DeliveryJob } from './notification-delivery.service';
import { NotificationChannel } from '../../../database/enums/notification-category.enum';
import { TelegramApiError } from '../../telegram/telegram-bot.client';

const { EMAIL, TELEGRAM } = NotificationChannel;

function setup(frontendUrl = 'https://shukayu.com.ua') {
  const mail = { sendNotificationEmail: jest.fn().mockResolvedValue(undefined) };
  const telegram = { configured: true, sendMessage: jest.fn().mockResolvedValue({}) };
  const links = { unlinkChat: jest.fn().mockResolvedValue(1) };
  const config = {
    get: jest.fn((key: string) => (key === 'app.frontendUrl' ? frontendUrl : undefined)),
  };
  const i18n = { t: jest.fn(() => 'Відкрити') };
  const service = new NotificationDeliveryService(
    config as never,
    i18n as never,
    mail as never,
    telegram as never,
    links as never,
  );
  return { service, mail, telegram, links };
}

const job = (overrides: Partial<DeliveryJob> = {}): DeliveryJob => ({
  accountId: 'a1',
  channels: [EMAIL, TELEGRAM],
  email: 'seller@example.com',
  telegramChatId: '777',
  title: 'Нова пропозиція <b>',
  message: 'На ваш запит "Ноутбук & сумка"',
  link: '/proposal/p1',
  lang: 'uk',
  ...overrides,
});

describe('NotificationDeliveryService', () => {
  it('sends email and a Telegram message with an "Open" button', async () => {
    const { service, mail, telegram } = setup();
    service.enqueue(job());
    await service.whenIdle();

    expect(mail.sendNotificationEmail).toHaveBeenCalledWith('seller@example.com', {
      title: 'Нова пропозиція <b>',
      message: 'На ваш запит "Ноутбук & сумка"',
      link: '/proposal/p1',
      lang: 'uk',
    });
    expect(telegram.sendMessage).toHaveBeenCalledWith(
      '777',
      '<b>Нова пропозиція &lt;b&gt;</b>\nНа ваш запит "Ноутбук &amp; сумка"',
      { button: { text: 'Відкрити', url: 'https://shukayu.com.ua/proposal/p1' } },
    );
  });

  it('sends the prepared card with its own button to Telegram', async () => {
    const { service, telegram } = setup();
    service.enqueue(
      job({ channels: [TELEGRAM], telegram: { html: '<b>Картка</b>', button: 'Переглянути' } }),
    );
    await service.whenIdle();
    expect(telegram.sendMessage).toHaveBeenCalledWith('777', '<b>Картка</b>', {
      button: { text: 'Переглянути', url: 'https://shukayu.com.ua/proposal/p1' },
    });
  });

  it('puts the link into the text when the site runs on localhost', async () => {
    const { service, telegram } = setup('http://localhost:3000');
    service.enqueue(job({ channels: [TELEGRAM] }));
    await service.whenIdle();
    const [, text, options] = telegram.sendMessage.mock.calls[0];
    expect(text).toContain('http://localhost:3000/proposal/p1');
    expect(options).toEqual({ button: undefined });
  });

  it('disconnects Telegram when the person blocked the bot', async () => {
    const { service, telegram, links } = setup();
    telegram.sendMessage.mockRejectedValueOnce(
      new TelegramApiError(403, 'Forbidden: bot was blocked by the user'),
    );
    service.enqueue(job({ channels: [TELEGRAM] }));
    await service.whenIdle();
    expect(links.unlinkChat).toHaveBeenCalledWith('777');
  });

  it('waits and retries once when Telegram asks to slow down', async () => {
    const { service, telegram } = setup();
    telegram.sendMessage.mockRejectedValueOnce(new TelegramApiError(429, 'Too Many Requests', 0));
    service.enqueue(job({ channels: [TELEGRAM] }));
    await service.whenIdle();
    expect(telegram.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('limits emails per person, not for the whole site', async () => {
    const { service, mail } = setup();
    for (let i = 0; i < 25; i++) service.enqueue(job({ channels: [EMAIL] }));
    for (let i = 0; i < 5; i++) service.enqueue(job({ accountId: 'a2', channels: [EMAIL] }));
    await service.whenIdle();

    const recipients = mail.sendNotificationEmail.mock.calls.length;
    expect(recipients).toBe(20 + 5);
  });

  it('a failing email does not stop the Telegram message', async () => {
    const { service, mail, telegram } = setup();
    mail.sendNotificationEmail.mockRejectedValueOnce(new Error('smtp down'));
    service.enqueue(job());
    await service.whenIdle();
    expect(telegram.sendMessage).toHaveBeenCalled();
  });
});
