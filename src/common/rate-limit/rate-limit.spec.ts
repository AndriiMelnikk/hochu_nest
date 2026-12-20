import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { I18nService } from 'nestjs-i18n';
import request from 'supertest';
import { AuthController } from '../../modules/auth/auth.controller';
import { AuthService } from '../../modules/auth/auth.service';
import { ContactController } from '../../modules/contact/contact.controller';
import { ContactService } from '../../modules/contact/contact.service';
import { RATE_LIMIT_OPTIONS } from './rate-limit';

describe('Rate limits on auth and contact endpoints', () => {
  let app: INestApplication;
  const authService = {
    login: jest.fn().mockResolvedValue({ access_token: 't' }),
    forgotPassword: jest.fn().mockResolvedValue({ success: true }),
    refreshToken: jest.fn().mockResolvedValue({ access_token: 't' }),
  };

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot(RATE_LIMIT_OPTIONS)],
      controllers: [AuthController, ContactController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: ContactService, useValue: { submitContactForm: jest.fn() } },
        { provide: I18nService, useValue: { t: (key: string) => key } },
      ],
    }).compile();
    const expressApp = moduleRef.createNestApplication<NestExpressApplication>();
    expressApp.set('trust proxy', 'loopback');
    app = expressApp;
    await app.init();
  });

  afterEach(() => app?.close());

  const login = (email: string, ip = '203.0.113.1') =>
    request(app.getHttpServer())
      .post('/auth/login')
      .set('X-Forwarded-For', ip)
      .send({ email, password: 'wrong-password' });

  it('stops password guessing for one account after 10 tries', async () => {
    for (let i = 0; i < 10; i++) {
      await login('victim@example.com').expect(200);
    }
    const blocked = await login('Victim@Example.com ').expect(429);
    expect(blocked.body.message).toBe('Забагато спроб. Спробуйте пізніше.');

    // Інший акаунт з тієї ж адреси та та сама пошта з іншої адреси ще працюють
    await login('other@example.com').expect(200);
    await login('victim@example.com', '198.51.100.7').expect(200);
  });

  it('limits one address to 30 logins across different emails', async () => {
    for (let i = 0; i < 30; i++) {
      await login(`user${i}@example.com`).expect(200);
    }
    await login('fresh@example.com').expect(429);
    await login('fresh@example.com', '198.51.100.7').expect(200);
  });

  it('allows 3 password reset emails per address and email in an hour', async () => {
    const forgot = () =>
      request(app.getHttpServer())
        .post('/auth/forgot-password')
        .set('Accept-Language', 'en')
        .send({ email: 'someone@example.com' });
    for (let i = 0; i < 3; i++) {
      await forgot().expect(200);
    }
    const blocked = await forgot().expect(429);
    expect(blocked.body.message).toBe('Too many attempts. Please try again later.');
  });

  it('allows 5 contact form messages per address in an hour', async () => {
    const send = () =>
      request(app.getHttpServer())
        .post('/contact')
        .send({ name: 'Ira', email: 'ira@example.com', message: 'Hello there' });
    for (let i = 0; i < 5; i++) {
      await send().expect(200);
    }
    await send().expect(429);
  });

  it('does not limit routes without a limit, like token refresh', async () => {
    for (let i = 0; i < 40; i++) {
      await request(app.getHttpServer())
        .post('/auth/refresh')
        .send({ refresh_token: 'x' })
        .expect((res) => expect(res.status).not.toBe(429));
    }
  });
});
