/**
 * Handler-level tests for `handleGiveawayDeleteSelection`: the selected
 * giveaway (carried as the select value) is deleted — its scheduled
 * draw job is cancelled and the document removed — and the listing is
 * re-rendered in place with the outcome on top.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageFlags, MessageFlagsBitField, PermissionFlagsBits } from 'discord.js';

import { giveawayJobKey } from '../../../src/application/giveaway/giveaway';
import { err, ok } from '../../../src/core/result';
import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import { handleGiveawayDeleteSelection } from '../../../src/handlers/commands/giveaway/shared/delete';
import { buildFakeBot, echoTranslatorWithParams } from '../../fixtures/discord/bot-fake';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import {
  buildStringSelectInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';
import { buildMessage } from '../../fixtures/discord/message-builder';
import { cardText } from '../../fixtures/discord/v2-card';

const GUILD_ID = 'guild-1';
const MESSAGE_ID = 'm1';

/** In-memory giveaway repo so a test can read back what was deleted. */
const makeRepos = (ownerId = 'owner-1') => {
  const stored = new Map([
    [
      MESSAGE_ID,
      {
        message_id: MESSAGE_ID,
        prize_owner_id: ownerId,
        channel_id: 'chan-1',
        prize: 'Prize',
        end_time: 4_102_444_800_000,
      },
    ],
  ]);
  return {
    stored,
    giveaway: {
      findByMessageId: vi.fn(async (id: string) => ok(stored.get(id) ?? null)),
      deleteByMessageId: async (id: string) => ok(stored.delete(id)),
      listAll: async () => ok([...stored.values()]),
    },
  };
};

interface BotOptions {
  readonly knownGuild?: boolean;
  readonly jobMap?: Map<string, { cancel: () => void }>;
  readonly extra?: Readonly<Record<string, unknown>>;
}

const makeBot = (repos: ReturnType<typeof makeRepos>, options: BotOptions = {}) => {
  const bag = { giveaway: repos.giveaway };
  const getRepos = (guildId: string) => (guildId === GUILD_ID ? bag : undefined);
  const guilds =
    options.knownGuild === false
      ? new Map()
      : new Map([[GUILD_ID, { id: GUILD_ID, channels: { cache: new Map() } }]]);
  return buildFakeBot({
    client: { guilds: { cache: guilds }, channels: { fetch: async () => null } },
    isAdmin: () => false,
    getRepos,
    guildRegistry: {
      getRepos,
      getChannel: () => undefined,
      getRole: () => undefined,
      listGuildIds: () => [],
    },
    jobMap: options.jobMap ?? new Map(),
    config: {},
    timeZone: 'UTC',
    ...options.extra,
  }).bot;
};

const makeInteraction = (values: string[], manager = false) => {
  const sink = newInteractionSink();
  const interaction = buildStringSelectInteraction({
    customId: 'giveaway_delete|0',
    values,
    userId: 'owner-1',
    guild: buildGuild({ id: GUILD_ID }),
    memberPermissions: manager ? [PermissionFlagsBits.ManageMessages] : [],
    message: buildMessage({
      id: 'listing',
      flags: new MessageFlagsBitField(MessageFlags.IsComponentsV2),
    }),
    sink,
  });
  return { interaction, sink };
};

/** The listing re-rendered in place: V2, outcome first. */
const inPlace = (sink: ReturnType<typeof newInteractionSink>): string => {
  expect(sink.deferUpdates).toHaveLength(1);
  expect(sink.defers).toEqual([]);
  expect(sink.editReplies).toHaveLength(1);
  const reply = sink.editReplies[0];
  expect(reply).toMatchObject({ content: '', embeds: [], flags: MessageFlags.IsComponentsV2 });
  return cardText(reply?.components ?? []);
};

afterEach(() => vi.clearAllMocks());

describe('handleGiveawayDeleteSelection', () => {
  it('deletes the selected giveaway, cancels its draw job and confirms', async () => {
    const repos = makeRepos();
    const cancel = vi.fn();
    const jobMap = new Map([[giveawayJobKey(MESSAGE_ID), { cancel }]]);
    const { interaction, sink } = makeInteraction([MESSAGE_ID]);

    await handleGiveawayDeleteSelection(interaction, makeBot(repos, { jobMap }));

    expect(repos.stored.has(MESSAGE_ID)).toBe(false);
    // The scheduled draw would otherwise fire for a deleted giveaway.
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(jobMap.has(giveawayJobKey(MESSAGE_ID))).toBe(false);
    expect(inPlace(sink)).toBe('replies:giveaway.delete_success');
  });

  it("refuses someone else's giveaway without moderation rights", async () => {
    const repos = makeRepos('someone-else');
    const { interaction, sink } = makeInteraction([MESSAGE_ID]);

    await handleGiveawayDeleteSelection(interaction, makeBot(repos));

    expect(repos.stored.has(MESSAGE_ID)).toBe(true);
    expect(inPlace(sink)).toBe('replies:giveaway.delete_forbidden');
  });

  it("lets a moderator delete someone else's giveaway", async () => {
    const repos = makeRepos('someone-else');
    const { interaction, sink } = makeInteraction([MESSAGE_ID], true);

    await handleGiveawayDeleteSelection(interaction, makeBot(repos));

    expect(repos.stored.has(MESSAGE_ID)).toBe(false);
    expect(inPlace(sink)).toBe('replies:giveaway.delete_success');
  });

  it('rejects when no giveaway was selected', async () => {
    const repos = makeRepos();
    const { interaction, sink } = makeInteraction([]);

    await handleGiveawayDeleteSelection(interaction, makeBot(repos));

    expect(repos.stored.has(MESSAGE_ID)).toBe(true);
    expect(inPlace(sink).split('\n')[0]).toBe('replies:giveaway.missing_message_id');
  });

  it('answers a missing per-guild database with a catalog key, not a raw English reason', async () => {
    const repos = makeRepos();
    const bot = makeBot(repos);
    // Registered guild, no repos bag: the `no_db` outcome.
    bot.guildRegistry.getRepos = () => undefined;
    const { interaction, sink } = makeInteraction([MESSAGE_ID]);

    await handleGiveawayDeleteSelection(interaction, bot);

    // Previously the reply interpolated the literal 'Database not found'
    // into the localised template, so a zh-TW user saw English.
    expect(inPlace(sink)).toBe('errors:db.not_found');
    expect(repos.stored.has(MESSAGE_ID)).toBe(true);
  });

  it('answers an unknown guild with the shared guild-not-found key', async () => {
    const repos = makeRepos();
    const { interaction, sink } = makeInteraction([MESSAGE_ID]);

    await handleGiveawayDeleteSelection(interaction, makeBot(repos, { knownGuild: false }));

    expect(inPlace(sink).split('\n')[0]).toBe('errors:command.guild_not_found');
    expect(repos.stored.has(MESSAGE_ID)).toBe(true);
  });
});

it('reports disabled database state with its trace ID', async () => {
  const bot = makeBot(makeRepos(), {
    extra: {
      translator: echoTranslatorWithParams(),
      connectionManager: { isDisabled: () => ({ traceId: 'trace-db' }) },
    },
  });
  bot.guildRegistry.getRepos = () => undefined;
  const { interaction, sink } = makeInteraction([MESSAGE_ID]);

  await handleGiveawayDeleteSelection(interaction, bot);

  expect(inPlace(sink)).toBe('errors:db.guild_disabled:{"traceId":"trace-db"}');
});

it('keeps the rest of the listing below the outcome', async () => {
  const repos = makeRepos();
  repos.stored.set('m2', {
    message_id: 'm2',
    prize_owner_id: 'owner-1',
    channel_id: 'chan-1',
    prize: 'Other',
    end_time: 4_102_444_800_000,
  });
  const { interaction, sink } = makeInteraction([MESSAGE_ID]);

  await handleGiveawayDeleteSelection(interaction, makeBot(repos));

  const text = inPlace(sink);
  expect(text.startsWith('replies:giveaway.delete_success')).toBe(true);
  expect(text).toContain('replies:giveaway.delete_list_title');
});

it('reports a failure privately without editing the V2 listing', async () => {
  const repos = makeRepos();
  repos.giveaway.findByMessageId.mockResolvedValueOnce(
    err(databaseErrorFrom(new Error('down'), { operation: 't' })) as never,
  );
  const { interaction, sink } = makeInteraction([MESSAGE_ID]);

  await handleGiveawayDeleteSelection(
    interaction,
    makeBot(repos, { extra: { translator: echoTranslatorWithParams() } }),
  );

  expect(sink.editReplies).toEqual([]);
  expect(sink.followUps[0]).toMatchObject({ flags: MessageFlags.Ephemeral });
  expect(sink.followUps[0]?.content).toMatch(/^replies:giveaway\.failed:/);
});
