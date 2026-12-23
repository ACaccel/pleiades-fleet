import { describe, expect, it, vi } from 'vitest';
import { ComponentType, MessageFlags, PermissionFlagsBits } from 'discord.js';

import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import GiveawayCancelAction from '../../../../src/handlers/commands/giveaway/actions/cancel';
import {
  buildFakeBot,
  echoTranslatorWithParams,
  guildScopedRepos,
} from '../../../fixtures/discord/bot-fake';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

const GUILD_ID = 'guild-1';

const buildRun = (listAll: ReturnType<typeof vi.fn>) => {
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    userId: 'owner-1',
    guild: buildGuild({ id: GUILD_ID }),
    memberPermissions: [PermissionFlagsBits.ManageMessages],
    sink,
  });
  const { bot } = buildFakeBot({
    client: { guilds: { cache: new Map([[GUILD_ID, {}]]) } },
    ...guildScopedRepos(GUILD_ID, { giveaway: { listAll } }),
    jobMap: new Map(),
    config: {},
    timeZone: 'UTC',
    isAdmin: () => false,
    translator: echoTranslatorWithParams(),
  });
  return { interaction, sink, bot };
};

/** Option values of every string select inside the reply's components. */
const offeredValues = (components: readonly unknown[] | undefined): string[] => {
  const values: string[] = [];
  const visit = (node: { type: number; components?: unknown[]; options?: { value: string }[] }) => {
    if (node.type === ComponentType.StringSelect)
      values.push(...(node.options ?? []).map((o) => o.value));
    (node.components as (typeof node)[] | undefined)?.forEach(visit);
  };
  for (const component of components ?? [])
    visit((component as { toJSON: () => Parameters<typeof visit>[0] }).toJSON());
  return values;
};

describe('giveaway cancel action', () => {
  it('privately offers the active giveaways for selection', async () => {
    const listAll = vi.fn().mockResolvedValue(
      ok([
        {
          message_id: 'm1',
          prize: 'Nitro',
          end_time: 4_102_444_800_000,
          prize_owner_id: 'owner-1',
        },
      ]),
    );
    const { interaction, sink, bot } = buildRun(listAll);

    await new GiveawayCancelAction().execute(interaction, bot);

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(offeredValues(sink.editReplies[0]?.components)).toEqual(['m1']);
  });

  it('reports a failed lookup privately with a trace id', async () => {
    const listAll = vi
      .fn()
      .mockResolvedValue(err(databaseErrorFrom(new Error('down'), { operation: 'list' })));
    const { interaction, sink, bot } = buildRun(listAll);

    await new GiveawayCancelAction().execute(interaction, bot);

    expect(sink.editReplies[0]?.components).toBeUndefined();
    const text = [...sink.editReplies, ...sink.followUps].map((p) => p.content).join('\n');
    expect(text).toMatch(/^replies:giveaway\.failed:/);
  });
});
