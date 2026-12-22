import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Message, MessageDocument } from '../../database/schemas/message.schema';
import { Account, AccountDocument } from '../../database/schemas/account.schema';
import { CreateMessageDto } from './dto/create-message.dto';
import { PaginationUtil } from '../../common/utils/pagination.util';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../../database/schemas/notification.schema';

@Injectable()
export class MessagesService {
  constructor(
    @InjectModel(Message.name) private messageModel: Model<MessageDocument>,
    @InjectModel(Account.name) private accountModel: Model<AccountDocument>,
    private notificationsService: NotificationsService,
  ) {}

  async create(createMessageDto: CreateMessageDto, senderId: string) {
    const { receiverId, content, requestId, proposalId } = createMessageDto;

    const receiver = await this.accountModel.findById(receiverId).exec();
    if (!receiver) {
      throw new NotFoundException(`Account with ID ${receiverId} not found`);
    }

    const message = new this.messageModel({
      senderId: new Types.ObjectId(senderId),
      receiverId: new Types.ObjectId(receiverId),
      requestId: requestId ? new Types.ObjectId(requestId) : null,
      proposalId: proposalId ? new Types.ObjectId(proposalId) : null,
      content,
      read: false,
    });

    await message.save();

    if (!this.notificationsService.isAccountOnline(receiverId)) {
      await this.notificationsService.dispatch({
        type: NotificationType.NEW_MESSAGE,
        accountId: receiverId,
        metadata: {
          senderAccountId: senderId,
          requestId: requestId ?? undefined,
          proposalId: proposalId ?? undefined,
        },
        link: '/messages',
        details: { messageText: content },
      });
    }

    await message.populate('senderId', 'name avatar');
    return await message.populate('receiverId', 'name avatar');
  }

  async findAll(
    userId: string,
    requestId?: string,
    proposalId?: string,
    otherUserId?: string,
    page?: number,
    pageSize?: number,
  ) {
    const normalizedPage = PaginationUtil.normalizePage(page);
    const normalizedPageSize = PaginationUtil.normalizePageSize(pageSize);
    const skip = PaginationUtil.getSkip(normalizedPage, normalizedPageSize);

    const query: Record<string, any> = {
      $or: [{ senderId: new Types.ObjectId(userId) }, { receiverId: new Types.ObjectId(userId) }],
    };

    if (requestId) {
      query.requestId = new Types.ObjectId(requestId);
    }

    if (proposalId) {
      query.proposalId = new Types.ObjectId(proposalId);
    }

    if (otherUserId) {
      query.$and = [
        {
          $or: [
            {
              senderId: new Types.ObjectId(userId),
              receiverId: new Types.ObjectId(otherUserId),
            },
            {
              senderId: new Types.ObjectId(otherUserId),
              receiverId: new Types.ObjectId(userId),
            },
          ],
        },
      ];
    }

    // To address the lint error regarding union type complexity, separate the await calls
    const foundResults = await this.messageModel
      .find(query)
      .populate('senderId', 'name avatar')
      .populate('receiverId', 'name avatar')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(normalizedPageSize)
      .exec();

    const totalCount = await this.messageModel.countDocuments(query).exec();

    return PaginationUtil.createPaginationResult(
      foundResults.reverse(),
      totalCount,
      normalizedPage,
      normalizedPageSize,
      '/api/messages',
      { requestId, proposalId, otherUserId },
    );
  }

  async getConversations(userId: string) {
    const conversations = await this.messageModel.aggregate([
      {
        $match: {
          $or: [
            { senderId: new Types.ObjectId(userId) },
            { receiverId: new Types.ObjectId(userId) },
          ],
        },
      },
      {
        $sort: { createdAt: -1 },
      },
      {
        $group: {
          _id: {
            $cond: [{ $eq: ['$senderId', new Types.ObjectId(userId)] }, '$receiverId', '$senderId'],
          },
          lastMessage: { $first: '$$ROOT' },
          unreadCount: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$receiverId', new Types.ObjectId(userId)] },
                    { $eq: ['$read', false] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      {
        $unwind: '$user',
      },
      {
        $project: {
          user: {
            _id: '$user._id',
            name: '$user.name',
            avatar: '$user.avatar',
          },
          lastMessage: {
            _id: '$lastMessage._id',
            content: '$lastMessage.content',
            createdAt: '$lastMessage.createdAt',
            read: '$lastMessage.read',
          },
          unreadCount: 1,
        },
      },
      {
        $sort: { 'lastMessage.createdAt': -1 },
      },
    ]);

    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return conversations;
  }

  async markAsRead(messageId: string, userId: string) {
    const message = await this.messageModel.findById(messageId).exec();
    if (!message) {
      throw new NotFoundException(`Message with ID ${messageId} not found`);
    }

    if (message.receiverId.toString() !== userId) {
      throw new ForbiddenException('You can only mark your own received messages as read');
    }

    message.read = true;
    await message.save();

    return { success: true };
  }
}
