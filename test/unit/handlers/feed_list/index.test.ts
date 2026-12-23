/**
 * `/feed list`'s Discord side: who sees which rows, the single in-place V2
 * panel it opens, and the failure boundary.
 *
 * Rendering of one row is covered by `subscription-line.test.ts` and the
 * panel's paging and removal by `list-panel.test.ts`. What matters here is
 * that the listing is bounded by the invoker's own channel access and that
 * it stays ephemeral throughout.
 */
import { describe, expect, it, vi } from 'vitest';
import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { Types } from 'mongoose';

import { panelComponents, panelTexts } from '../feed-shared/panel/helpers';
import FeedList from '../../../../src/handlers/commands/feed/actions/list';
import { expectV2Edit } from '../../../helpers/v2-edit';
import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import type { FeedSubscriptionDoc } from '../../../../src/persistence/schemas/feed-subscription.schema';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { buildTextChannel } from '../../../fixtures/discord/channel-builder';
import { buildGuild } from '../../../fixtures/discord/guild-builder';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';

const GUILD_ID = 'g-1';
const USER_ID = 'u-1';
const OPEN_CHANNEL = 'chan-open';
const PRIVATE_CHANNEL = 'chan-private';

const subscription = (overrides: Partial<FeedSubscriptionDoc> = {}): FeedSubscriptionDoc => ({
  _id: new Types.ObjectId(),
  platform: 'fake',
  // Long enough that sixty of them cannot fit in one message.
  account: 'account-x'.padEnd(40, 'x'),
  channel_id: OPEN_CHANNEL,
  created_by: USER_ID,
  created_at: 1_700_000_000_000,
  filter: { media: 'media_only' },
  ...overrides,
});

const manyIn = (channelId: string, count: number): FeedSubscriptionDoc[] =>
  Array.from({ length: count }, (_, index) =>
    subscription({ channel_id: channelId, account: `account-${String(index)}`.padEnd(40, 'x') }),
  );

const build = (fixture: { docs?: readonly FeedSubscriptionDoc[]; repoFails?: boolean } = {}) => {
  const guild = buildGuild({
    id: GUILD_ID,
    channels: [
      buildTextChannel({
        id: OPEN_CHANNEL,
        permissionsBySubject: { [USER_ID]: [PermissionFlagsBits.ViewChannel] },
      }),
      // The invoker holds nothing here, so its rows must not appear.
      buildTextChannel({ id: PRIVATE_CHANNEL, permissionsBySubject: { [USER_ID]: [] } }),
    ],
    members: [{ id: USER_ID }],
  });
  const list = vi.fn(async () =>
    fixture.repoFails === true
      ? err(databaseErrorFrom(new Error('boom'), { operation: 'test' }))
      : ok(fixture.docs ?? []),
  );
  const { bot } = buildFakeBot({
    translator: echoTranslatorWithParams(),
    connectionManager: { isDisabled: () => undefined },
    getRepos: () => ({ feedSubscription: { list } }),
  });
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    commandName: 'feed_list',
    guild,
    userId: USER_ID,
    sink,
  });
  return { bot, interaction, sink, list };
};

/** Everything the command put on screen as text. */
const shown = (sink: ReturnType<typeof newInteractionSink>): string =>
  sink.editReplies.flatMap((message) => [message.content ?? '', ...panelTexts(message)]).join('\n');

describe('/feed list', () => {
  it('answers ephemerally', async () => {
    const { bot, interaction, sink } = build();

    await new FeedList().execute(interaction, bot);

    expect(sink.defers[0]?.flags).toBe(MessageFlags.Ephemeral);
  });

  it('reports an empty list without opening a panel', async () => {
    const { bot, interaction, sink } = build();

    await new FeedList().execute(interaction, bot);

    expect(sink.editReplies).toHaveLength(1);
    expect(sink.editReplies[0]?.content).toContain('replies:feed.list_empty');
    expect(panelComponents(sink.editReplies[0])).toEqual([]);
    expect(sink.followUps).toHaveLength(0);
  });

  it('hides subscriptions in channels the invoker cannot see', async () => {
    const { bot, interaction, sink } = build({
      docs: [
        subscription({ channel_id: OPEN_CHANNEL, account: 'visible' }),
        subscription({ channel_id: PRIVATE_CHANNEL, account: 'secret' }),
      ],
    });

    await new FeedList().execute(interaction, bot);

    const content = shown(sink);
    expect(content).toContain('@visible');
    expect(content).not.toContain('@secret');
    expect(content).not.toContain(PRIVATE_CHANNEL);
    expect(JSON.stringify(panelComponents(sink.editReplies[0]))).not.toContain('secret');
  });

  it('counts only what it shows, and hints at nothing it withheld', async () => {
    // A "1 more you cannot see" would leak the very fact the channel's
    // permissions exist to hide.
    const { bot, interaction, sink } = build({
      docs: [
        subscription({ channel_id: OPEN_CHANNEL }),
        subscription({ channel_id: PRIVATE_CHANNEL }),
      ],
    });

    await new FeedList().execute(interaction, bot);

    expect(shown(sink)).toContain('replies:feed.list_header:{"total":1}');
  });

  it('reports an empty list when every subscription is out of reach', async () => {
    const { bot, interaction, sink } = build({
      docs: [subscription({ channel_id: PRIVATE_CHANNEL })],
    });

    await new FeedList().execute(interaction, bot);

    expect(sink.editReplies[0]?.content).toContain('replies:feed.list_empty');
  });

  it('opens one V2 message holding the list and its editor controls', async () => {
    const visible = subscription({ account: 'visible' });
    const { bot, interaction, sink } = build({ docs: [visible] });

    await new FeedList().execute(interaction, bot);

    expect(sink.editReplies).toHaveLength(1);
    expect(sink.followUps).toHaveLength(0);
    const sent = expectV2Edit(sink.editReplies[0] ?? {});
    expect(sink.editReplies[0]?.allowedMentions).toEqual({ parse: [] });
    const controls = panelComponents(sink.editReplies[0]);
    expect(controls.map((control) => control.custom_id?.split('|')[2])).toEqual([
      'remove',
      'target',
      'cancel',
    ]);
    expect(controls[1]?.options?.map((option) => option.value)).toEqual([visible._id.toString()]);
    expect(sent.length).toBe(1);
  });

  it('pages a long list in place instead of sending follow-ups', async () => {
    const { bot, interaction, sink } = build({ docs: manyIn(OPEN_CHANNEL, 60) });

    await new FeedList().execute(interaction, bot);

    expect(sink.followUps).toHaveLength(0);
    expectV2Edit(sink.editReplies[0] ?? {});
    const page = panelComponents(sink.editReplies[0]).filter((c) =>
      c.custom_id?.includes('|page|'),
    );
    expect(page.map((c) => [c.custom_id?.split('|')[3], c.disabled])).toEqual([
      ['0', true],
      ['-1', true],
      ['1', false],
    ]);
  });

  it('falls back to the traced failure copy when the database refuses', async () => {
    const { bot, interaction, sink } = build({ repoFails: true });

    await new FeedList().execute(interaction, bot);

    expect(sink.editReplies).toHaveLength(1);
    expect(sink.editReplies[0]?.content).toContain('replies:feed.failed');
    expect(sink.editReplies[0]?.content).toContain('traceId');
  });
});
