import { vi } from 'vitest';
import type { AnnouncementDeps } from '../../../../src/application/announcement/deps';
import {
  buildAnnouncementGuild,
  FakeAnnouncementRepo,
  GUILD_ID,
  type GuildHarnessOptions,
} from '../../../fixtures/announcement';
import { echoTranslator, spyLogger } from '../../../fixtures/runtime';

export const NOW = 10_000_000;

/** Service dependencies over a fake repository and the fixture guild. */
export const serviceHarness = (
  options: GuildHarnessOptions & {
    readonly enabled?: boolean;
    readonly admins?: readonly string[];
    readonly publisherRoleIds?: readonly string[];
    readonly now?: number;
  } = {},
) => {
  const repo = new FakeAnnouncementRepo();
  const discord = buildAnnouncementGuild(options);
  const jobMap = new Map();
  const logger = spyLogger();
  const isEnabled = vi.fn(() => options.enabled ?? true);
  let now = options.now ?? NOW;
  const deps: AnnouncementDeps = {
    client: { guilds: { cache: new Map([[GUILD_ID, discord.guild]]) } } as never,
    botId: 'bot-1',
    registry: {
      getRepos: (guildId: string) => (guildId === GUILD_ID ? { announcement: repo } : undefined),
      getChannel: () => undefined,
      listGuildIds: () => [GUILD_ID],
    },
    jobMap,
    logger,
    translator: echoTranslator(),
    settings: {
      get: () =>
        ({
          settings: { announcements: { publisherRoleIds: [...(options.publisherRoleIds ?? [])] } },
        }) as never,
      isEnabled,
    },
    isAdmin: (userId) => (options.admins ?? ['200000000000000001']).includes(userId),
    now: () => now,
  };
  return {
    ...discord,
    repo,
    deps,
    jobMap,
    logger,
    isEnabled,
    setNow: (value: number) => {
      now = value;
    },
  };
};
