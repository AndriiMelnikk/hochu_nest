import { UnauthorizedException } from '@nestjs/common';
import {
  escapeTelegramHtml,
  isPublicUrl,
  proposalFacts,
  ratingStars,
  renderTelegramCard,
  requestFacts,
  type TelegramFact,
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

  const t = (key: string, args?: Record<string, string | number>) =>
    args ? `${key}(${Object.values(args).join('-')})` : key;
  const plain = (facts: TelegramFact[]) => facts.map(({ label, value }) => `${label}: ${value}`);

  it('describes a request in the language of the recipient', () => {
    const facts = requestFacts(
      {
        title: 'Ноутбук',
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
    expect(plain(facts)).toEqual([
      'category: Electronics',
      'budget: budget_range(10 000-25 000)',
      'location: Львів',
      'condition: condition_used',
      'urgency: urgency_4',
    ]);
    expect(plain(requestFacts({ title: 'Без деталей', budgetMax: 500 }, 'uk', t))).toEqual([
      'budget: budget_up_to(500)',
    ]);
  });

  it('describes a proposal and skips unknown levels', () => {
    const proposal = { title: 'Камера', price: 3500 };
    expect(
      plain(
        proposalFacts(
          {
            ...proposal,
            estimatedTime: 2,
            warranty: 5,
            itemCondition: 'new',
            seller: { name: 'Іван', rating: 4.75, completedDeals: 3 },
          },
          t,
        ),
      ),
    ).toEqual([
      'price: price_value(3 500)',
      'time: time_2',
      'warranty: warranty_5',
      'condition: condition_new',
      'seller: Іван · ⭐ 4.8 · deals(3)',
    ]);
    expect(
      plain(proposalFacts({ ...proposal, estimatedTime: 30, warranty: 0, seller: null }, t)),
    ).toEqual(['price: price_value(3 500)']);
  });

  it('renders a card: escaped parts separated by blank lines, long quote shortened', () => {
    const html = renderTelegramCard({
      heading: 'Нова пропозиція',
      intro: 'На запит:',
      subject: '«A & <b>»',
      facts: [{ icon: '📍', label: 'Місто', value: '<Львів>' }],
      quoteTitle: 'Камера',
      quote: `  Перший   рядок\n\n\n\n<i>другий ${'x'.repeat(500)}`,
    });
    expect(html).toMatch(
      /^<b>Нова пропозиція<\/b>\n\nНа запит:\n<b>«A &amp; &lt;b&gt;»<\/b>\n\n📍 Місто: <b>&lt;Львів&gt;<\/b>\n\n<blockquote><b>Камера<\/b>\nПерший рядок\n\n&lt;i&gt;другий x+…<\/blockquote>$/,
    );
    expect(renderTelegramCard({ heading: 'Лише заголовок' })).toBe('<b>Лише заголовок</b>');
  });

  it('shows the rating as stars', () => {
    expect(ratingStars(4)).toBe('★★★★☆ 4/5');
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
