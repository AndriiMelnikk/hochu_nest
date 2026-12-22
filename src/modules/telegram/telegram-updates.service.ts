import { Injectable, Logger } from '@nestjs/common';
import { I18nService } from 'nestjs-i18n';
import { normalizeLocale } from '../../common/utils/locale.util';
import { TelegramBotClient, TelegramUpdate } from './telegram-bot.client';
import { escapeTelegramHtml } from './telegram-format';
import { TelegramLinkService } from './telegram-link.service';

/** Обробка того, що люди пишуть боту: /start КОД, /start, /stop, блокування бота. */
@Injectable()
export class TelegramUpdatesService {
  private readonly logger = new Logger(TelegramUpdatesService.name);

  constructor(
    private readonly links: TelegramLinkService,
    private readonly bot: TelegramBotClient,
    private readonly i18n: I18nService,
  ) {}

  async handle(update: TelegramUpdate): Promise<void> {
    const member = update.my_chat_member;
    if (member && member.chat.type === 'private') {
      if (['kicked', 'left'].includes(member.new_chat_member.status)) {
        await this.links.unlinkChat(member.chat.id);
      }
      return;
    }

    const message = update.message;
    if (!message?.text || message.chat.type !== 'private') return;

    const lang = normalizeLocale(message.from?.language_code);
    const [command, argument] = message.text.trim().split(/\s+/, 2);
    const name = command.split('@')[0].toLowerCase();

    if (name === '/start' && argument) {
      const linked = await this.links.linkByToken(argument, {
        id: message.chat.id,
        username: message.from?.username ?? message.chat.username,
      });
      const key = !linked ? 'link_invalid' : linked.kind === 'admin' ? 'admin_linked' : 'linked';
      await this.reply(message.chat.id, key, lang, {
        email: linked?.label ?? '',
        login: linked?.label ?? '',
      });
      return;
    }

    if (name === '/stop') {
      const count = await this.links.unlinkChat(message.chat.id);
      await this.reply(message.chat.id, count > 0 ? 'unlinked' : 'not_linked', lang);
      return;
    }

    await this.reply(message.chat.id, 'help', lang);
  }

  private async reply(
    chatId: number,
    key: string,
    lang: string,
    args: Record<string, string> = {},
  ): Promise<void> {
    const safeArgs = Object.fromEntries(
      Object.entries(args).map(([name, value]) => [name, escapeTelegramHtml(value)]),
    );
    const text = this.i18n.t(`common.telegram.bot.${key}`, { lang, args: safeArgs });
    try {
      await this.bot.sendMessage(chatId, text);
    } catch (error) {
      this.logger.warn(`Could not reply to a Telegram chat: ${(error as Error).message}`);
    }
  }
}
