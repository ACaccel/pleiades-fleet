/**
 * The schema of every bot's `config.json`: the base fields every bot reads,
 * composed with the feature blocks registered in {@link CONFIG_BLOCKS}.
 *
 * Each feature keeps its zod schema beside its code; the registry names the
 * `config.json` key, the schema and the bots that accept it.
 * {@link parseBotConfig} validates a whole file at startup, unknown keys
 * included, and `npm run config:docs` renders the same registry into
 * `docs/reference/config.md`.
 *
 * Validation only accepts or rejects: the bot receives the file as written,
 * and each feature still parses its own block and applies its defaults.
 */
import { z } from 'zod';

import { aiConfigBlockSchema } from '../application/ai/policy';
import { opsDigestConfigSchema } from '../application/ops-digest/config';
import { bugReportBlockSchema } from '../application/bug-report/config';
import { usageConfigSchema } from '../application/usage/config';
import { ArchivePolicySchema } from '../core/archive/policy';
import { SUPPORTED_LOCALES } from '../core/i18n';
import { permissionRankConfigSchema } from '../core/plugin';
import { getSlashCommandClass } from '../handlers/commands';
import { GroupedCommand } from '../handlers/commands/grouped-command';
import { tempRoleBlockSchema } from '../handlers/commands/role/shared/config';
import { levelRolesSchema } from '../handlers/commands/level/shared/config';
import { autoReplyConfigSchema } from '../plugins/auto-reply/config';
import { earthquakeAlertConfigSchema } from '../plugins/earthquake/plugin';
import { guildEventsConfigSchema } from '../plugins/guild-events/config';
import { identitySyncConfigSchema } from '../plugins/identity-sync/config';
import { llmAutoReplyConfigSchema } from '../plugins/llm-auto-reply/config';
import { archiveRuntimeSchema } from '../plugins/message-backup/config';
import { notificationRoutesSchema } from '../plugins/notification-relay/plugin';
import { socialFeedConfigSchema } from '../plugins/social-feed/config';
import { socialLinkPreviewConfigSchema } from '../plugins/social-link-preview/config';
import { guildSettingsOperatorSchema } from './guild-settings';
import { threadModerationConfigSchema } from './thread-moderation';

/** Every bot personality: one `src/bot/<name>/` composition root each (a test keeps them in step). */
export const BOT_NAMES = ['gopher', 'konata', 'msg-archive', 'nijika', 'tomori'] as const;
export type BotName = (typeof BOT_NAMES)[number];

export const isBotName = (name: string): name is BotName =>
  (BOT_NAMES as readonly string[]).includes(name);

/** The bots with a `/settings` panel and the features it governs. */
const SETTINGS_BOTS = ['nijika', 'tomori'] as const;

const isTimeZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const guildConfigSchema = z
  .object({
    channels: z
      .record(z.string(), z.string().min(1))
      .optional()
      .describe('Symbolic channel names (`debug`, `event`, `giveaway`) mapped to channel IDs'),
    permission_rank: permissionRankConfigSchema
      .optional()
      .describe('Channel privacy ranks, member clearance and per-feature channel ceilings'),
  })
  .strict();

const baseShape = {
  admin: z
    .array(z.string().min(1))
    .optional()
    .describe('Bot-admin user IDs: `/ai whitelist`, anonymous `/talk`, `/db`, `/archive`, notices'),
  language: z
    .enum(SUPPORTED_LOCALES)
    .optional()
    .describe('Default display locale, also for registered command text; `zh-TW` when omitted'),
  timeZone: z
    .string()
    .refine(isTimeZone, 'must be an IANA time zone')
    .optional()
    .describe('IANA zone for report calendars and dates; `UTC` when omitted'),
  commands: z
    .array(z.string().min(1))
    .optional()
    .describe('Command IDs to expose; grouped roots such as `feed`, never subcommand paths'),
  disabled_command_routes: z
    .array(
      z.string().regex(/^[a-z0-9_-]+( [a-z0-9_-]+){1,2}$/, 'must be `<command> [group] <route>`'),
    )
    .optional()
    .describe(
      'Grouped-command routes this bot does not offer, such as `fun gay` or `role temp create`',
    ),
  guilds: z
    .record(z.string(), guildConfigSchema)
    .optional()
    .describe('Per-guild channel names and permission ranks, keyed by guild ID'),
};

/** The base fields alone, for the generated reference. */
export const BASE_CONFIG_SCHEMA = z.object(baseShape).strict();

/** The fields every bot reads; feature blocks extend it per bot. */
export type Config = z.input<typeof BASE_CONFIG_SCHEMA>;

/**
 * `archive_policy` is the archive policy without `guildIds`, which come from
 * `backup_server`; it is checked by the archive's own schema with those filled.
 */
const archivePolicyBlockSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, ctx) => {
    const result = ArchivePolicySchema.safeParse({ ...value, guildIds: [] });
    if (!result.success) for (const issue of result.error.issues) ctx.addIssue({ ...issue });
  })
  .describe('Bot and webhook admission rules (`version`, `bots`, `webhooks`)');

interface ConfigBlock {
  readonly schema: z.ZodType;
  /** The bots that accept the key; any other bot rejects it. */
  readonly bots: readonly BotName[];
  /** The module that owns the block, named in the generated reference. */
  readonly owner: string;
  readonly description: string;
  /** Required where accepted; blocks are optional by default. */
  readonly required?: true;
}

/** Every feature block, by `config.json` key. */
export const CONFIG_BLOCKS = {
  guild_settings: {
    schema: guildSettingsOperatorSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/bot/guild-settings.ts',
    description: 'Operator ceilings the `/settings` panel stays within',
  },
  thread_moderation: {
    schema: threadModerationConfigSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/bot/thread-moderation.ts',
    description: 'Thread moderation (`/thread` management and votes); requires `MONGO_URI`',
  },
  bug_report: {
    schema: bugReportBlockSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/application/bug-report/config.ts',
    description: 'Hub forum for `/bug_report` tickets and its tag names',
  },
  guild_events: {
    schema: guildEventsConfigSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/plugins/guild-events/config.ts',
    description: 'Guild event mirroring and the attachment cache for deleted messages',
  },
  social_link_preview: {
    schema: socialLinkPreviewConfigSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/plugins/social-link-preview/config.ts',
    description: 'Link previews: providers, limits, proxies and gallery readers',
  },
  auto_reply: {
    schema: autoReplyConfigSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/plugins/auto-reply/config.ts',
    description: 'Keyword and random replies managed with `/reply`',
  },
  temp_role: {
    schema: tempRoleBlockSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/handlers/commands/role/shared/config.ts',
    description: 'Limits for temporary notification roles',
  },
  social_feed: {
    schema: socialFeedConfigSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/plugins/social-feed/config.ts',
    description: 'Feed polling and the platforms `/feed` may follow',
  },
  earthquake_alert: {
    schema: earthquakeAlertConfigSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/plugins/earthquake/internal/alert-config.ts',
    description: 'Early-warning ping threshold',
  },
  level_roles: {
    schema: levelRolesSchema,
    bots: SETTINGS_BOTS,
    owner: 'src/handlers/commands/level/shared/config.ts',
    description: '`level_<n>` thresholds mapped to the role IDs `/level sync` grants',
  },
  usage: {
    schema: usageConfigSchema,
    bots: ['konata', 'nijika', 'tomori'],
    owner: 'src/application/usage/config.ts',
    description: 'Usage counters, their day time zone and retention, and the presence hub',
  },
  ai: {
    schema: aiConfigBlockSchema,
    bots: ['konata'],
    owner: 'src/application/ai/policy.ts',
    description: 'Allowed models, the default model and per-user rate limits for `/talk`',
  },
  notificationRoutes: {
    schema: notificationRoutesSchema,
    bots: ['konata'],
    owner: 'src/plugins/notification-relay/internal/config.ts',
    description: 'Named routes (guild and channel) for the notification relay API',
  },
  ops_digest: {
    schema: opsDigestConfigSchema,
    bots: ['konata'],
    owner: 'src/application/ops-digest/config.ts',
    description: 'Daily and weekly operator digest: channel, time and weekday',
  },
  llm_auto_reply: {
    schema: llmAutoReplyConfigSchema,
    bots: ['gopher'],
    owner: 'src/plugins/llm-auto-reply/config.ts',
    description: 'Self-hosted LLM auto-reply endpoint, channels and limits',
  },
  identity_sync: {
    schema: identitySyncConfigSchema,
    bots: ['gopher'],
    owner: 'src/plugins/identity-sync/config.ts',
    description: 'Daily avatar and nickname sync with a source user',
  },
  backup_server: {
    schema: z.array(z.string().min(1)),
    bots: ['msg-archive'],
    owner: 'src/bot/msg-archive/msg-archive.ts',
    description: 'Guild IDs whose messages are archived',
    required: true,
  },
  backup_interval_minutes: {
    schema: z.number().int().positive().max(35_791),
    bots: ['msg-archive'],
    owner: 'src/bot/msg-archive/msg-archive.ts',
    description: 'Initial periodic backup interval for guilds without a stored schedule; 60',
  },
  backup_log_enabled: {
    schema: z.boolean(),
    bots: ['msg-archive'],
    owner: 'src/bot/msg-archive/msg-archive.ts',
    description: 'Write a per-guild transcript of each backup pass under `logs/backup/`',
  },
  archive_policy: {
    schema: archivePolicyBlockSchema,
    bots: ['msg-archive'],
    owner: 'src/core/archive/policy.ts',
    description: 'Which bot and webhook messages the archive admits',
  },
  archive_runtime: {
    schema: archiveRuntimeSchema,
    bots: ['msg-archive'],
    owner: 'src/plugins/message-backup/config.ts',
    description: 'Archive concurrency, polling, inbox limits and storage budget',
  },
} as const satisfies Record<string, ConfigBlock>;

type Blocks = typeof CONFIG_BLOCKS;
type BlockKey = keyof Blocks;
type KeysFor<B extends BotName> = {
  [K in BlockKey]: B extends Blocks[K]['bots'][number] ? K : never;
}[BlockKey];
type BlockShape<B extends BotName> = {
  [K in KeysFor<B>]: Blocks[K] extends { readonly required: true }
    ? Blocks[K]['schema']
    : z.ZodOptional<Blocks[K]['schema']>;
};
type BotSchema<B extends BotName> = z.ZodObject<typeof baseShape & BlockShape<B>, z.core.$strict>;

/** The configuration a bot accepts, as written in its `config.json`. */
export type BotConfig<B extends BotName> = z.input<BotSchema<B>>;

/**
 * Each `disabled_command_routes` entry must name a route of a grouped
 * command the bot lists in `commands`; anything else is a typo that would
 * silently leave the route on.
 */
const checkDisabledRoutes = (
  config: { commands?: string[] | undefined; disabled_command_routes?: string[] | undefined },
  ctx: z.RefinementCtx,
): void => {
  const listed = new Set(config.commands ?? []);
  (config.disabled_command_routes ?? []).forEach((entry, index) => {
    const [name = ''] = entry.split(' ');
    const Command = listed.has(name) ? getSlashCommandClass(name) : undefined;
    const command = Command === undefined ? undefined : new Command();
    if (command instanceof GroupedCommand && command.routePaths().includes(entry)) return;
    ctx.addIssue({
      code: 'custom',
      path: ['disabled_command_routes', index],
      message: `"${entry}" is not a route of a grouped command listed in \`commands\``,
    });
  });
};

/** The composed, strict schema of one bot's `config.json`. */
export const botConfigSchema = <B extends BotName>(bot: B): BotSchema<B> => {
  const shape: Record<string, z.ZodType> = { ...baseShape };
  for (const [key, block] of Object.entries(CONFIG_BLOCKS) as [string, ConfigBlock][]) {
    if (!block.bots.includes(bot)) continue;
    shape[key] = block.required === true ? block.schema : block.schema.optional();
  }
  // The loop adds exactly the blocks whose `bots` list `bot`, optional unless
  // `required`, which is what `BlockShape<B>` computes; TypeScript cannot follow
  // a runtime-built shape, so the result is restated as that type.
  return z
    .object(shape)
    .strict()
    .superRefine((config, ctx) =>
      checkDisabledRoutes(config as Parameters<typeof checkDisabledRoutes>[0], ctx),
    ) as unknown as BotSchema<B>;
};

/**
 * Validate a parsed `config.json` for `bot`.
 *
 * @param source - Where the file came from, named in the error.
 * @throws {Error} listing every invalid or unknown field.
 */
export const parseBotConfig = <B extends BotName>(
  bot: B,
  raw: unknown,
  source: string,
): BotConfig<B> => {
  const result = botConfigSchema(bot).safeParse(raw);
  if (!result.success) {
    throw new Error(`Invalid config for ${bot} at ${source}:\n${z.prettifyError(result.error)}`);
  }
  return raw as BotConfig<B>;
};
