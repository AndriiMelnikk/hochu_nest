import { UnauthorizedException } from '@nestjs/common';
import {
  escapeTelegramHtml,
  formatNotification,
  isPublicUrl,
  requestDetails,
} from './telegram-format';
import { TelegramWebhookController } from './telegram-webhook.controller';

describe('Telegram formatting', () => {
  it('escapes the characters Telegram HTML treats as markup', () => {
    expect(escapeTelegramHtml('<script> & "x"')).toBe('&lt;script&gt; &amp; "x"');
  });

  it('allows buttons only for public addresses', () => {
    expect(isPublicUrl('https://shukayu.com.ua/request/1')).toBe(true);
    expect(isPublicUrl('http://localhost:3000/request/1')).toBe(false);
    expect(isPublicUrl('http://127.0.0.1:3000')).toBe(false);
    expect(isPublicUrl('not a url')).toBe(false);
  });

  it('describes a request: category, budget, city and a shortened description', () => {
    const t = (key: string, args?: Record<string, string | number>) =>
      args ? `${key}(${Object.values(args).join('-')})` : key;
    const text = requestDetails(
      {
        title: 'Ноутбук',
        description: `  Потрібен\nноутбук ${'x'.repeat(500)}`,
        category: { uk: 'Електроніка', en: 'Electronics' },
        budgetMin: 10000,
        budgetMax: 25000,
        location: 'Львів',
        itemCondition: 'used',
        urgency: 4,
      },
      'en',
      t,
    );
    const [facts, description] = text.split('\n\n');
    expect(facts.split('\n')).toEqual([
      'category: Electronics',
      'budget: budget_range(10 000-25 000)',
      'location: Львів',
      'condition: condition_used',
      'urgency: urgency_4',
    ]);
    expect(description.startsWith('Потрібен ноутбук x')).toBe(true);
    expect(description.endsWith('…')).toBe(true);
    expect(description.length).toBe(401);

    expect(requestDetails({ title: 'Без деталей', budgetMax: 500 }, 'uk', t)).toBe(
      'budget: budget_up_to(500)',
    );
  });

  it('escapes the details appended to a notification', () => {
    expect(formatNotification('Новий запит', 'текст', 'Місто: <Львів>')).toBe(
      '<b>Новий запит</b>\nтекст\n\nМісто: &lt;Львів&gt;',
    );
  });
});

describe('TelegramWebhookController', () => {
  const updates = { handle: jest.fn().mockResolvedValue(undefined) };
  const config = { get: jest.fn(() => 'secret-from-setwebhook-1234') };
  const controller = new TelegramWebhookController(updates as never, config as never);
  const update = { update_id: 1 };

  beforeEach(() => jest.clearAllMocks());

  it('rejects requests without the secret Telegram was given', async () => {
    await expect(controller.receive(undefined, update)).rejects.toThrow(UnauthorizedException);
    await expect(controller.receive('wrong', update)).rejects.toThrow(UnauthorizedException);
    expect(updates.handle).not.toHaveBeenCalled();
  });

  it('handles updates with the right secret and answers ok even if handling fails', async () => {
    await expect(controller.receive('secret-from-setwebhook-1234', update)).resolves.toEqual({
      ok: true,
    });
    updates.handle.mockRejectedValueOnce(new Error('db down'));
    await expect(controller.receive('secret-from-setwebhook-1234', update)).resolves.toEqual({
      ok: true,
    });
  });

  it('rejects everything when no secret is configured', async () => {
    config.get.mockReturnValueOnce('');
    await expect(controller.receive('', update)).rejects.toThrow(UnauthorizedException);
  });
});
