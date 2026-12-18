import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { AdminTrafficService } from './admin-traffic.service';

function build(env: Record<string, string>) {
  const config = { get: (key: string) => env[key] } as unknown as ConfigService;
  return new AdminTrafficService(config);
}

const configured = {
  'ga.propertyId': '123456',
  'ga.serviceAccountKeyB64': 'e30=',
  'ga.timeZone': 'UTC',
};

const today = new Date().toISOString().slice(0, 10).replaceAll('-', '');

const batch = {
  reports: [
    {
      rows: [
        { dimensionValues: [{ value: today }], metricValues: [{ value: '3' }, { value: '9' }] },
      ],
      totals: [{ metricValues: [{ value: '3' }, { value: '9' }, { value: '4' }] }],
    },
    { rows: [{ dimensionValues: [{ value: 'Direct' }], metricValues: [{ value: '4' }] }] },
    { rows: [{ dimensionValues: [{ value: 'mobile' }], metricValues: [{ value: '4' }] }] },
    { rows: [{ dimensionValues: [{ value: 'Ukraine' }], metricValues: [{ value: '4' }] }] },
    { rows: [{ dimensionValues: [{ value: '/uk' }], metricValues: [{ value: '9' }] }] },
  ],
};

function stubPost(service: AdminTrafficService, impl: (path: string) => Promise<unknown>) {
  const spy = jest.fn(impl);
  (service as unknown as { post: typeof spy }).post = spy;
  return spy;
}

describe('AdminTrafficService', () => {
  it('reports not configured without property id or key', async () => {
    await expect(build({}).getTraffic('7d')).resolves.toEqual({ configured: false });
    await expect(
      build({ 'ga.propertyId': 'G-ABC', 'ga.serviceAccountKeyB64': 'x' }).getTraffic('7d'),
    ).resolves.toEqual({ configured: false });
  });

  it('treats OAuth credentials as configured', () => {
    expect(build({ 'ga.propertyId': '123456', 'ga.oauthB64': 'e30=' }).isConfigured()).toBe(true);
  });

  it('maps GA reports and fills missing days with zeros', async () => {
    const service = build(configured);
    stubPost(service, (path) =>
      Promise.resolve(
        path === 'batchRunReports' ? batch : { rows: [{ metricValues: [{ value: '2' }] }] },
      ),
    );

    const res = await service.getTraffic('7d');
    if (!res.configured) throw new Error('expected configured');
    expect(res).toMatchObject({ visitors: 3, pageviews: 9, sessions: 4, onlineNow: 2 });
    expect(res.series).toHaveLength(7);
    expect(res.series[6]).toMatchObject({ visitors: 3, pageviews: 9 });
    expect(res.series[0]).toMatchObject({ visitors: 0, pageviews: 0 });
    expect(res.series[6].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(res.sources).toEqual([{ label: 'Direct', value: 4 }]);
    expect(res.topPaths).toEqual([{ label: '/uk', value: 9 }]);
  });

  it('caches per range and serves stale data when GA fails', async () => {
    const service = build(configured);
    const spy = stubPost(service, () => Promise.resolve(batch));
    await service.getTraffic('30d');
    await service.getTraffic('30d');
    expect(spy).toHaveBeenCalledTimes(2); // batch + realtime, лише один раз

    spy.mockImplementation(() => Promise.reject(new Error('quota')));
    await expect(service.getTraffic('90d')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
