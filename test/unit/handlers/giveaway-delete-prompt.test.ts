/**
 * Handler-level tests for `handleGiveawayDeletePrompt`: instead of
 * asking for a message id, the command lists the guild's active
 * giveaways in a V2 container with a select menu. An empty list
 * short-circuits to an informational reply.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComponentType, MessageFlags, PermissionFlagsBits } from 'discord.js';

import { ok } from '../../../src/core/result';
import { handleGiveawayDeletePrompt } from '../../../src/handlers/commands/giveaway-shared/delete';
import { buildFakeBot, echoTranslatorWithParams } from '../../fixtures/discord/bot-fake';
import { buildGuild } from '../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../fixtures/discord/interaction-builder';
import { cardText } from '../../fixtures/discord/v2-card';
import {
  V2_MAX_COMPONENTS,
  V2_MAX_TEXT_LENGTH,
  countV2Components,
  v2TextLength,
} from '../../../src/infra/discord/v2';

const GUILD_ID = 'guild-1';

const makeRepos = (
  giveaways: ReadonlyArray<{
    message_id: string;
    prize: string;
    end_time: number;
    prize_owner_id?: string;
    channel_id?: string;
  }>,
) => ({
  giveaway: {
    listAll: vi.fn().mockResolvedValue(ok(giveaways)),
  },
});

const makeBot = (
  repos: ReturnType<typeof makeRepos>,
  extra: Readonly<Record<string, unknown>> = {},
) => {
  const getRepos = (guildId: string) => (guildId === GUILD_ID ? repos : undefined);
  return buildFakeBot({
    client: { guilds: { cache: new Map([[GUILD_ID, {}]]) } },
    getRepos,
    guildRegistry: {
      getRepos,
      getChannel: () => undefined,
      getRole: () => undefined,
      listGuildIds: () => [],
    },
    jobMap: new Map(),
    config: {},
    timeZone: 'UTC',
    isAdmin: () => false,
    ...extra,
  }).bot;
};

const makeInteraction = (manager = true) => {
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    userId: 'owner-1',
    guild: buildGuild({ id: GUILD_ID }),
    memberPermissions: manager ? [PermissionFlagsBits.ManageMessages] : [],
    sink,
  });
  return { interaction, sink };
};

interface FlatComponent {
  type: number;
  components?: FlatComponent[];
  options?: { value: string }[];
}

/** The option values of every select menu inside the prompt's container. */
const offeredValues = (components: readonly unknown[] | undefined): string[] => {
  const values: string[] = [];
  const visit = (component: FlatComponent): void => {
    if (component.type === ComponentType.StringSelect)
      values.push(...(component.options ?? []).map((option) => option.value));
    component.components?.forEach(visit);
  };
  for (const component of components ?? [])
    visit((component as { toJSON: () => FlatComponent }).toJSON());
  return values;
};

afterEach(() => vi.clearAllMocks());

describe('handleGiveawayDeletePrompt', () => {
  it('renders a select menu of active giveaways', async () => {
    const repos = makeRepos([
      { message_id: 'm1', prize: 'Nitro', end_time: 4_102_444_800_000 },
      { message_id: 'm2', prize: 'Game key', end_time: 4_102_444_800_000 },
    ]);
    const { interaction, sink } = makeInteraction();

    await handleGiveawayDeletePrompt(interaction, makeBot(repos));

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    const reply = sink.editReplies[0];
    expect(reply).toMatchObject({ content: '', embeds: [], flags: MessageFlags.IsComponentsV2 });
    // One container holding the listing and a single 25-option select.
    expect(reply?.components).toHaveLength(1);
    expect(cardText(reply?.components ?? [])).toContain('replies:giveaway.delete_list_title');
    expect(offeredValues(reply?.components)).toEqual(['m1', 'm2']);
  });

  it('degrades a very long listing to an "N more" line within the V2 limits', async () => {
    const repos = makeRepos(
      Array.from({ length: 140 }, (_, i) => ({
        message_id: `m${String(i)}`,
        prize: 'x'.repeat(200),
        end_time: 4_102_444_800_000,
        channel_id: 'c1',
      })),
    );
    const { interaction, sink } = makeInteraction();

    await handleGiveawayDeletePrompt(interaction, makeBot(repos));

    const components = sink.editReplies[0]?.components ?? [];
    expect(cardText(components)).toContain('replies:giveaway.delete_list_more');
    expect(offeredValues(components)).toHaveLength(125);
    expect(v2TextLength(components as never)).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(countV2Components(components as never)).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
  });

  it('replies that there are no active giveaways when the list is empty', async () => {
    const { interaction, sink } = makeInteraction();

    await handleGiveawayDeletePrompt(interaction, makeBot(makeRepos([])));

    expect(sink.editReplies).toEqual([{ content: 'replies:giveaway.no_active_giveaways' }]);
  });

  it('offers a member without moderation rights only their own giveaways', async () => {
    const repos = makeRepos([
      { message_id: 'm1', prize: 'Mine', end_time: 4_102_444_800_000, prize_owner_id: 'owner-1' },
      { message_id: 'm2', prize: 'Theirs', end_time: 4_102_444_800_000, prize_owner_id: 'x' },
    ]);
    const { interaction, sink } = makeInteraction(false);

    await handleGiveawayDeletePrompt(interaction, makeBot(repos));

    expect(offeredValues(sink.editReplies[0]?.components)).toEqual(['m1']);
  });
});

it('reports disabled database state with its trace ID', async () => {
  const bot = makeBot(makeRepos([]), {
    translator: echoTranslatorWithParams(),
    connectionManager: { isDisabled: () => ({ traceId: 'trace-db' }) },
  });
  const { interaction, sink } = makeInteraction();
  bot.guildRegistry.getRepos = () => undefined;

  await handleGiveawayDeletePrompt(interaction, bot);

  expect(sink.editReplies).toEqual([
    { content: 'errors:db.guild_disabled:{"traceId":"trace-db"}' },
  ]);
});
