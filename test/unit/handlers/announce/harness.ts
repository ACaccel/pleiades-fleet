import { ChannelType, ComponentType } from 'discord.js';
import type { BaseBot } from '../../../../src/bot';
import type { Translator } from '../../../../src/core/i18n';
import {
  AUTHOR_ID,
  buildAnnouncementGuild,
  CHANNEL_ID,
  FakeAnnouncementRepo,
  GUILD_ID,
  type GuildHarnessOptions,
} from '../../../fixtures/announcement';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  buildButtonInteraction,
  buildChatInputInteraction,
  buildModalSubmitInteraction,
  buildStringSelectInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

/** A Tomori-like bot with announcements, a fake repository and the fixture guild. */
export const handlerHarness = (
  options: GuildHarnessOptions & {
    readonly admins?: readonly string[];
    readonly enabled?: boolean;
    readonly settings?: boolean;
    readonly translator?: Translator;
  } = {},
) => {
  const repo = new FakeAnnouncementRepo();
  const discord = buildAnnouncementGuild(options);
  const repos = { announcement: repo };
  const { bot, logger } = buildFakeBot({
    translator: options.translator ?? echoTranslatorWithParams(),
    clientId: 'bot-1',
    client: { guilds: { cache: new Map([[GUILD_ID, discord.guild]]) } },
    guildSettings:
      options.settings === false
        ? undefined
        : {
            get: () => ({ settings: { announcements: { publisherRoleIds: [] } } }),
            isEnabled: () => options.enabled ?? true,
          },
    getRepos: (guildId: string) => (guildId === GUILD_ID ? repos : undefined),
    guildRegistry: {
      getRepos: (guildId: string) => (guildId === GUILD_ID ? repos : undefined),
      getChannel: () => undefined,
      listGuildIds: () => [GUILD_ID],
    },
    jobMap: new Map(),
    isAdmin: (userId: string) => (options.admins ?? [AUTHOR_ID]).includes(userId),
    timeZone: 'Asia/Taipei',
  });
  const guild = discord.guild as never;
  const sinks: ReturnType<typeof newInteractionSink>[] = [];
  const fresh = (): ReturnType<typeof newInteractionSink> => {
    const sink = newInteractionSink();
    sinks.push(sink);
    return sink;
  };
  const textChannel = { id: CHANNEL_ID, type: ChannelType.GuildText };
  return {
    ...discord,
    repo,
    bot: bot as BaseBot,
    logger,
    /** What the most recent interaction sent. */
    last: () => {
      const sink = sinks.at(-1);
      if (!sink) throw new Error('no interaction yet');
      return sink;
    },
    command: (subcommand: string, userId = AUTHOR_ID, attachments = {}) =>
      buildChatInputInteraction({
        sink: fresh(),
        commandName: 'announce',
        subcommand,
        userId,
        guild,
        channel: textChannel as never,
        attachments,
      }),
    button: (customId: string, userId = AUTHOR_ID, messageId = 'preview-1') =>
      buildButtonInteraction({
        sink: fresh(),
        customId,
        userId,
        guild,
        message: { id: messageId } as never,
      }),
    select: (customId: string, values: string[], userId = AUTHOR_ID) =>
      buildStringSelectInteraction({
        sink: fresh(),
        customId,
        values,
        userId,
        guild,
        message: { id: 'panel-1' } as never,
      }),
    modal: (
      customId: string,
      fields: {
        readonly text?: Readonly<Record<string, string>>;
        readonly selects?: Readonly<Record<string, readonly string[]>>;
        readonly resources?: Readonly<Record<string, readonly string[]>>;
      },
      options: { readonly userId?: string; readonly messageId?: string } = {},
    ) => {
      const interaction = buildModalSubmitInteraction({
        sink: fresh(),
        customId,
        userId: options.userId ?? AUTHOR_ID,
        guild,
        ...(options.messageId === undefined ? {} : { message: { id: options.messageId } as never }),
        textInputs: fields.text ?? {},
        selectValues: fields.selects ?? {},
      });
      const getField = (id: string) => {
        const values = fields.resources?.[id];
        if (values === undefined) throw new TypeError(`Modal field "${id}" not found`);
        return { type: ComponentType.ChannelSelect, customId: id, values };
      };
      Object.assign(interaction.fields, { getField });
      Object.assign(interaction, { fetchReply: async () => ({ id: 'preview-1' }) });
      return interaction;
    },
  };
};

/** The first JSON-serialized payload a sink list recorded. */
export const json = (value: unknown): string => JSON.stringify(value);

/** Every component object in a payload, nested ones included, as Discord JSON. */
export const componentsOf = (payload: unknown): Record<string, unknown>[] => {
  const found: Record<string, unknown>[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value !== null && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (typeof record.type === 'number') found.push(record);
      Object.values(record).forEach(visit);
    }
  };
  visit(JSON.parse(JSON.stringify(payload)));
  return found;
};

/** The text of every text display in a payload, joined by newlines. */
export const textOf = (payload: unknown): string =>
  componentsOf(payload)
    .filter((component) => component.type === 10)
    .map((component) => String(component.content))
    .join('\n');
