import { Types } from 'mongoose';
import { AdminProductAnalyticsService } from './admin-product-analytics.service';

type Pipeline = { $match?: unknown; $group?: { _id: unknown } }[];

const exec = <T>(value: T) => ({ exec: () => Promise.resolve(value) });

/** Модель-заглушка: countDocuments за фільтром, aggregate за типом пайплайна. */
function model(opts: {
  count?: (filter?: Record<string, unknown>) => number;
  daily?: { _id: string; count: number }[];
  group?: unknown[];
}) {
  return {
    countDocuments: (filter?: Record<string, unknown>) => exec(opts.count?.(filter) ?? 0),
    aggregate: (pipeline: Pipeline) => {
      const id = pipeline.find((s) => s.$group)?.$group?._id;
      const isDaily = typeof id === 'object' && id !== null && '$dateToString' in id;
      return exec(isDaily ? (opts.daily ?? []) : (opts.group ?? []));
    },
  };
}

const isPrev = (filter?: Record<string, unknown>) =>
  !!(filter?.createdAt as { $lt?: Date } | undefined)?.$lt;
const isRange = (filter?: Record<string, unknown>) => !!filter?.createdAt && !isPrev(filter);

describe('AdminProductAnalyticsService', () => {
  const now = new Date('2026-12-18T10:00:00Z');
  const cats = Array.from({ length: 8 }, () => new Types.ObjectId());

  function build() {
    const accounts = model({
      count: (f) => (isRange(f) ? 4 : isPrev(f) ? 2 : 50),
      daily: [{ _id: '2026-12-18', count: 3 }],
    });
    const profiles = model({
      group: [
        { _id: 'buyer', count: 40 },
        { _id: 'seller', count: 12 },
      ],
    });
    const requests = model({
      count: (f) => {
        if (f?.proposalsCount) return 3;
        if (f?.status) return 9;
        return isRange(f) ? 10 : isPrev(f) ? 5 : 0;
      },
      daily: [{ _id: '2026-12-12', count: 2 }],
      group: cats.map((id, i) => ({ _id: id, count: 10 - i })),
    });
    const proposals = model({ count: (f) => (isRange(f) ? 7 : isPrev(f) ? 0 : 30) });
    const categories = {
      find: () => ({
        lean: () =>
          exec([{ _id: cats[0], translations: { uk: { title: 'Авто' }, en: { title: 'Cars' } } }]),
      }),
    };
    return new AdminProductAnalyticsService(
      accounts as never,
      profiles as never,
      requests as never,
      proposals as never,
      categories as never,
    );
  }

  it('returns totals, period comparison and a gap-free daily series', async () => {
    const res = await build().get('7d', now);

    expect(res.totals).toEqual({
      users: 50,
      buyers: 40,
      sellers: 12,
      activeRequests: 9,
      activeWithoutProposals: 3,
      proposals: 30,
    });
    expect(res.period).toEqual({
      users: { current: 4, previous: 2 },
      requests: { current: 10, previous: 5 },
      proposals: { current: 7, previous: 0 },
    });
    expect(res.series).toHaveLength(7);
    expect(res.series[0]).toEqual({ date: '2026-12-12', users: 0, requests: 2, proposals: 0 });
    expect(res.series[6]).toEqual({ date: '2026-12-18', users: 3, requests: 0, proposals: 0 });
  });

  it('names top categories and folds the rest into "other"', async () => {
    const res = await build().get('30d', now);

    expect(res.categories).toHaveLength(7);
    expect(res.categories[0]).toEqual({
      id: String(cats[0]),
      title: { uk: 'Авто', en: 'Cars' },
      count: 10,
    });
    expect(res.categories[1].title).toBeNull();
    expect(res.categories[6]).toEqual({ id: 'other', title: null, count: 7 });
  });
});
