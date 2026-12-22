import { plainToInstance } from 'class-transformer';
import mongoose, { Types } from 'mongoose';
import { ProfileSchema } from '../../../database/schemas/profile.schema';
import { NotificationPreferencesService } from './notification-preferences.service';
import { defaultNotificationPreferences } from '../../../database/schemas/notification-preferences.schema';
import { NotificationChannel } from '../../../database/enums/notification-category.enum';
import { UpdateNotificationPreferencesDto } from '../dto/update-notification-preferences.dto';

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

  it('keeps the fields a partial patch does not mention', async () => {
    // Як у ValidationPipe: DTO — екземпляр класу. Непередані поля не повинні ставати undefined
    // і затирати збережені: сайт отримував відповідь без enabled і показував помилку
    const profile = {
      notificationPreferences: defaultNotificationPreferences(),
      save: jest.fn().mockResolvedValue(undefined),
    };
    profileModel.findOne.mockReturnValue({ exec: jest.fn().mockResolvedValue(profile) });

    const channels = [NotificationChannel.IN_APP, NotificationChannel.TELEGRAM];
    const dto = plainToInstance(UpdateNotificationPreferencesDto, {
      messages: { channels },
      new_requests: { location: 'Львів' },
    });
    const updated = await service.update(profileId, accountId, dto);

    expect(updated.messages).toEqual({ enabled: true, channels });
    expect(updated.new_requests).toEqual({
      enabled: true,
      channels: [NotificationChannel.IN_APP],
      categories: [],
      location: 'Львів',
    });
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
