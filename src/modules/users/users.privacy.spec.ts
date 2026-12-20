import { model, Model } from 'mongoose';
import { Account, AccountSchema } from '../../database/schemas/account.schema';
import { Profile, ProfileSchema } from '../../database/schemas/profile.schema';
import { UsersService } from './users.service';

const AccountModel = model('PrivacyAccount', AccountSchema) as unknown as Model<Account>;
const ProfileModel = model('PrivacyProfile', ProfileSchema) as unknown as Model<Profile>;

const SECRETS = ['PASSWORD_HASH', 'RESET_TOKEN', 'GOOGLE_ID'];

function setup() {
  const account = new AccountModel({
    email: 'owner@example.test',
    password: 'PASSWORD_HASH',
    googleId: 'GOOGLE_ID',
    resetPasswordToken: 'RESET_TOKEN',
    resetPasswordExpires: new Date(),
  });
  const profile = new ProfileModel({
    accountId: account._id,
    type: 'buyer',
    name: 'Olena',
    blockReason: 'INTERNAL_BLOCK_REASON',
    blockedBy: 'INTERNAL_ADMIN',
  });

  // Запит, який відтворює Mongoose: populate підставляє акаунт, lean віддає звичайний об'єкт
  const query = (doc: any) => {
    const q = {
      populate: () => {
        doc.accountId = account;
        return q;
      },
      lean: () => ({ exec: () => Promise.resolve(doc.toObject()) }),
      exec: () => Promise.resolve(doc),
    };
    return q;
  };
  const byId = (doc: { _id: unknown }) => (id: unknown) =>
    String(id) === String(doc._id)
      ? query(doc)
      : { ...query(null), exec: () => Promise.resolve(null) };
  const missing = () => {
    const q: any = { populate: () => q, lean: () => q, exec: () => Promise.resolve(null) };
    return q;
  };

  const accountModel = {
    findById: (id: unknown) => (String(id) === String(account._id) ? byId(account)(id) : missing()),
  };
  const profileModel = {
    findById: (id: unknown) => (String(id) === String(profile._id) ? byId(profile)(id) : missing()),
    find: () => ({ exec: () => Promise.resolve([profile]) }),
    findOne: () => query(profile),
  };
  const service = new UsersService(
    accountModel as never,
    profileModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, accountId: String(account._id), profileId: String(profile._id) };
}

describe('UsersService: приватність акаунта', () => {
  it.each(['accountId', 'profileId'] as const)(
    'публічний GET /users/:id за %s не віддає приватних даних',
    async (key) => {
      const ctx = setup();
      const json = JSON.stringify(await ctx.service.findOnePublic(ctx[key]));

      for (const secret of [...SECRETS, 'owner@example.test', 'INTERNAL_']) {
        expect(json).not.toContain(secret);
      }
      expect(json).not.toContain('notificationPreferences');
      expect(json).toContain('Olena');
      expect(json).toContain(ctx.accountId);
    },
  );

  it('GET /users/me віддає власнику email, але не секрети', async () => {
    const { service, accountId, profileId } = setup();
    const result = await service.findMe(accountId, profileId);

    expect(result.account).toMatchObject({ email: 'owner@example.test', isAdmin: false });
    for (const secret of SECRETS) expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('невідомий ID дає 404', async () => {
    const { service } = setup();
    await expect(service.findOnePublic('000000000000000000000000')).rejects.toThrow('not found');
  });
});
