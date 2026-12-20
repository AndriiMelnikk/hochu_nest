import mongoose, { Types } from 'mongoose';
import { ProfileSchema } from '../../../database/schemas/profile.schema';
import { NotificationPreferencesService } from './notification-preferences.service';
import { defaultNotificationPreferences } from '../../../database/schemas/notification-preferences.schema';
import { NotificationChannel } from '../../../database/enums/notification-category.enum';

describe('NotificationPreferencesService', () => {
  const profileId = new Types.ObjectId().toString();
  const accountId = new Types.ObjectId().toString();

  const profileModel = {
    findOne: jest.fn(),
  };
  const i18n = { t: jest.fn((key: string) => key) };

  const service = new NotificationPreferencesService(profileModel as never, i18n as never);

  it('returns default preferences', () => {
    const defaults = service.getDefaults();
    expect(defaults.new_requests.enabled).toBe(true);
    expect(defaults.messages.channels).toEqual([NotificationChannel.IN_APP]);
  });

  it('merges partial preference updates', async () => {
    const current = defaultNotificationPreferences();
    const profile = {
      notificationPreferences: current,
      save: jest.fn().mockResolvedValue(undefined),
    };

    profileModel.findOne.mockReturnValue({ exec: jest.fn().mockResolvedValue(profile) });

    const updated = await service.update(profileId, accountId, {
      messages: { enabled: false },
    });

    expect(updated.messages.enabled).toBe(false);
    expect(updated.reviews.enabled).toBe(true);
    expect(profile.save).toHaveBeenCalled();
  });

  it('merges preferences stored as a Mongoose subdocument', async () => {
    // Справжній документ, а не простий об'єкт: розгортання subdocument через { ... }
    // дає службові поля Mongoose замість категорій — саме так падав прод
    const ProfileModel = mongoose.model('ProfilePrefsMergeSpec', ProfileSchema);
    const profile = new ProfileModel({ accountId: new Types.ObjectId(), type: 'buyer' });
    jest.spyOn(profile, 'save').mockResolvedValue(profile);
    profileModel.findOne.mockReturnValue({ exec: jest.fn().mockResolvedValue(profile) });

    const categoryId = new Types.ObjectId().toString();
    const updated = await service.update(profileId, accountId, {
      new_requests: { categories: [categoryId] },
      messages: { enabled: false },
    });

    expect(updated.new_requests.enabled).toBe(true);
    expect(updated.new_requests.categories.map(String)).toEqual([categoryId]);
    expect(updated.messages.enabled).toBe(false);
    expect(updated.reviews.enabled).toBe(true);
    expect(profile.notificationPreferences.messages.enabled).toBe(false);
  });
});
