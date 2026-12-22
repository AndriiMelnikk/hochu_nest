import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { RequestsService } from './requests.service';
import { RequestStatus } from '../../database/schemas/request.schema';

function setup(status: RequestStatus) {
  const buyerId = new Types.ObjectId();
  const doc = {
    _id: new Types.ObjectId(),
    buyerId: { _id: buyerId },
    status,
    title: 'Купити ноутбук',
    description: 'Потрібен ноутбук для навчання',
    images: ['a.jpg'],
    budgetMax: 20000,
    rejectionReason: status === RequestStatus.REJECTED ? 'Мало деталей' : undefined,
    edits: [] as unknown[],
    save: jest.fn().mockResolvedValue(undefined),
  };
  const proposalModel = { countDocuments: jest.fn().mockResolvedValue(0) };
  const requestModel = { deleteOne: jest.fn(() => ({ exec: () => Promise.resolve() })) };
  const service = new RequestsService(
    requestModel as never,
    proposalModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { t: (key: string) => key } as never,
    { confirmUploads: jest.fn(), deleteFile: jest.fn(), assertKnownUrls: jest.fn() } as never,
    {} as never,
  );
  jest.spyOn(service, 'findOne').mockResolvedValue(doc as never);
  return { service, doc, requestModel, buyer: buyerId.toString() };
}

describe('RequestsService: edits go through moderation', () => {
  it('editing the text of an approved request sends it back to moderation', async () => {
    const { service, doc, buyer } = setup(RequestStatus.ACTIVE);
    await service.update(String(doc._id), { title: 'Купити телефон' }, buyer);
    expect(doc.status).toBe(RequestStatus.PENDING);
    expect(doc.save).toHaveBeenCalled();
  });

  it('replacing photos also sends it back to moderation', async () => {
    const { service, doc, buyer } = setup(RequestStatus.ACTIVE);
    await service.update(String(doc._id), { images: ['b.jpg'] }, buyer);
    expect(doc.status).toBe(RequestStatus.PENDING);
  });

  it('a fixed rejected request goes back to the queue without the old reason', async () => {
    const { service, doc, buyer } = setup(RequestStatus.REJECTED);
    await service.update(String(doc._id), { description: 'Ноутбук 15 дюймів, 16 ГБ' }, buyer);
    expect(doc.status).toBe(RequestStatus.PENDING);
    expect(doc.rejectionReason).toBeUndefined();
  });

  it('changing only the budget keeps an approved request live', async () => {
    const { service, doc, buyer } = setup(RequestStatus.ACTIVE);
    await service.update(String(doc._id), { budgetMax: 25000 }, buyer);
    expect(doc.status).toBe(RequestStatus.ACTIVE);
  });

  it('closed, completed and cancelled requests cannot be edited', async () => {
    for (const status of [RequestStatus.CLOSED, RequestStatus.COMPLETED, RequestStatus.CANCELLED]) {
      const { service, doc, buyer } = setup(status);
      await expect(service.update(String(doc._id), { title: 'Нове' }, buyer)).rejects.toThrow(
        BadRequestException,
      );
      expect(doc.save).not.toHaveBeenCalled();
    }
  });

  it('a request with a deal cannot be deleted', async () => {
    for (const status of [RequestStatus.CLOSED, RequestStatus.COMPLETED]) {
      const { service, doc, buyer, requestModel } = setup(status);
      await expect(service.remove(String(doc._id), buyer)).rejects.toThrow(BadRequestException);
      expect(requestModel.deleteOne).not.toHaveBeenCalled();
    }
  });
});
