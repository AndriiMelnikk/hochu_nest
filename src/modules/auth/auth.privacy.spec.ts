import * as bcrypt from 'bcrypt';
import { model, Model } from 'mongoose';
import { Account, AccountSchema } from '../../database/schemas/account.schema';
import { AuthService } from './auth.service';

const AccountModel = model('AuthPrivacyAccount', AccountSchema) as unknown as Model<Account>;

function setup() {
  const account = new AccountModel({
    email: 'owner@example.test',
    password: 'PASSWORD_HASH',
    googleId: 'GOOGLE_ID',
    resetPasswordToken: 'RESET_TOKEN',
    resetPasswordExpires: new Date(Date.now() + 60_000),
  });
  const save = jest.spyOn(account, 'save').mockResolvedValue(account);

  const found: any = { select: jest.fn(() => found), exec: () => Promise.resolve(account) };
  const accountModel = { findById: () => found, findOne: jest.fn(() => found) };
  const profileModel = {
    findOne: () => ({ exec: () => Promise.resolve({ _id: account._id }) }),
    find: () => ({ lean: () => ({ exec: () => Promise.resolve([]) }) }),
  };
  const revokeSessions = jest.fn(() => ({ exec: () => Promise.resolve() }));
  class RefreshTokenModel {
    static deleteMany = revokeSessions;
    save = () => Promise.resolve();
  }
  const service = new AuthService(
    accountModel as never,
    profileModel as never,
    RefreshTokenModel as never,
    { sign: () => 'jwt' } as never,
    { get: () => '7d' } as never,
    { t: (key: string) => key } as never,
    {} as never,
  );
  return { service, account, accountModel, save, revokeSessions, id: String(account._id) };
}

describe('AuthService: приватність акаунта', () => {
  it('відповідь із токенами не містить секретів акаунта', async () => {
    const { service, id } = setup();
    const result = await service.switchProfile(id, id);

    expect(result.account).toMatchObject({ email: 'owner@example.test', isAdmin: false });
    for (const secret of ['PASSWORD_HASH', 'RESET_TOKEN', 'GOOGLE_ID']) {
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  });

  it('скидання пароля працює й робить токен одноразовим', async () => {
    const { service, account, accountModel, save, revokeSessions } = setup();
    await service.resetPassword({ token: 'RESET_TOKEN', newPassword: 'new-password-1' });

    // Старі сесії (зокрема вкрадені) після скидання пароля не діють
    expect(revokeSessions).toHaveBeenCalledWith({ accountId: account._id });

    expect(accountModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ resetPasswordToken: 'RESET_TOKEN' }),
    );
    expect(await bcrypt.compare('new-password-1', account.password!)).toBe(true);
    expect(account.resetPasswordToken).toBeUndefined();
    expect(account.resetPasswordExpires).toBeUndefined();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('токен скидання не вибирається з бази за замовчуванням', () => {
    for (const path of ['resetPasswordToken', 'resetPasswordExpires']) {
      expect(AccountSchema.path(path).options).toMatchObject({ select: false });
    }
  });
});
