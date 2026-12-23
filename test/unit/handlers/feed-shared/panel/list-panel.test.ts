/**
 * The `/feed list` panel after it is open: removing a subscription from a
 * row, returning from the editor to the list, closing, and keeping the
 * message inside the V2 limits however long the list is.
 */
import { describe, expect, it, vi } from 'vitest';
import { ComponentType, MessageFlags } from 'discord.js';

import FeedPanelButton from '../../../../../src/handlers/buttons/feed_panel';
import FeedPanelSelect from '../../../../../src/handlers/select-menus/feed_panel';
import { feedPanelId } from '../../../../../src/handlers/feed-shared/panel/session';
import { toFeedPanelTarget } from '../../../../../src/handlers/feed-shared/panel/subscription-line';
import { err, ok } from '../../../../../src/core/result';
import { bindTranslator } from '../../../../../src/core/i18n';
import { renderFeedPanel } from '../../../../../src/handlers/feed-shared/panel/view';
import { databaseErrorFrom } from '../../../../../src/persistence/error-translator';
import {
  buildButtonInteraction,
  buildStringSelectInteraction,
  newInteractionSink,
} from '../../../../fixtures/discord/interaction-builder';
import { expectV2Edit, rejectLegacyEdits } from '../../../../helpers/v2-edit';
import { ofType } from '../../../../fixtures/discord/v2-card';
import { buildPanel, message, panelComponents, panelContent, storedSubscription } from './helpers';

const openList = (count: number, longNames = false) => {
  const fixture = buildPanel();
  const docs = Array.from({ length: count }, (_, index) =>
    storedSubscription({
      account: `${longNames ? 'x'.repeat(90) : 'target'}${String(index)}`,
      last_seen_timestamp: 1_700_000_000 + index,
    }),
  );
  fixture.session.draft = { kind: 'list', page: 0, targets: docs.map(toFeedPanelTarget) };
  const deleteWhere = vi.fn(async () => ok([] as ReturnType<typeof storedSubscription>[]));
  fixture.getRepos.mockReturnValue({
    feedSubscription: { find: fixture.find, upsert: fixture.upsert, deleteWhere },
  } as never);
  return { ...fixture, docs, deleteWhere };
};

/** The subscriptions the open list still holds. */
const listTargets = (fixture: ReturnType<typeof openList>) => {
  const draft = fixture.session.draft;
  if (draft.kind !== 'list') throw new Error('Expected the list view');
  return draft.targets;
};

const press = async (
  fixture: ReturnType<typeof openList>,
  action: string,
  detail = '',
  overrides: { message?: unknown } = {},
) => {
  const sink = newInteractionSink();
  const interaction = buildButtonInteraction({
    guild: fixture.guild,
    message,
    customId: feedPanelId(fixture.session.id, action, detail),
    sink,
  });
  if (overrides.message) Object.assign(interaction, { message: overrides.message });
  await new FeedPanelButton().execute(interaction, fixture.bot);
  return { sink, interaction };
};

describe('feed list panel', () => {
  it('stays inside the V2 limits on a full page of long accounts', () => {
    const fixture = openList(40, true);
    const rendered = renderFeedPanel(fixture.session, bindTranslator(fixture.bot.translator));

    const components = expectV2Edit(rendered);
    expect(ofType(components, ComponentType.Section)).toHaveLength(8);
  });

  it('removes only the chosen subscription and says so in place', async () => {
    const fixture = openList(3);
    const [first, second] = fixture.docs;
    fixture.deleteWhere.mockResolvedValue(ok([second!]));

    const { sink } = await press(fixture, 'remove', second!._id.toString());

    expect(fixture.deleteWhere).toHaveBeenCalledWith({
      channelId: second!.channel_id,
      platform: second!.platform,
      accounts: [second!.account],
    });
    expect(fixture.session.draft).toMatchObject({ kind: 'list' });
    const remaining = listTargets(fixture);
    expect(remaining.map((target) => target.id)).not.toContain(second!._id.toString());
    expect(remaining.map((target) => target.id)).toContain(first!._id.toString());
    const text = panelContent(sink);
    expect(text).toContain('replies:feed.panel.removed');
    expect(text).toContain('replies:feed.list_header:{"total":2}');
    expectV2Edit(sink.editReplies[0] ?? {});
  });

  it('drops a row that someone else already removed without claiming the removal', async () => {
    const fixture = openList(2);
    const { sink } = await press(fixture, 'remove', fixture.docs[0]!._id.toString());

    const text = panelContent(sink);
    expect(text).toContain('replies:feed.panel.remove_missing');
    expect(text).not.toContain('replies:feed.panel.removed');
    expect(listTargets(fixture)).toHaveLength(1);
  });

  it('refuses to remove from a channel the invoker can no longer see', async () => {
    const fixture = openList(1);
    fixture.permissions['u-1'] = [];

    const { sink } = await press(fixture, 'remove', fixture.docs[0]!._id.toString());

    expect(fixture.deleteWhere).not.toHaveBeenCalled();
    expect(panelContent(sink)).toContain('replies:feed.invoker_cannot_view');
    expect(listTargets(fixture)).toHaveLength(1);
  });

  it('keeps the row when the deletion fails', async () => {
    const fixture = openList(1);
    fixture.deleteWhere.mockResolvedValue(
      err(databaseErrorFrom(new Error('offline'), { operation: 'test' })) as never,
    );

    const { sink } = await press(fixture, 'remove', fixture.docs[0]!._id.toString());

    expect(panelContent(sink)).toContain('replies:feed.failed');
    expect(listTargets(fixture)).toHaveLength(1);
  });

  it('rejects a removal for a row the list never held', async () => {
    const fixture = openList(1);

    const { sink } = await press(fixture, 'remove', 'forged');

    expect(fixture.deleteWhere).not.toHaveBeenCalled();
    expect(panelContent(sink)).toContain('replies:feed.panel.expired');
  });

  it('shows an empty panel after the last subscription is removed', async () => {
    const fixture = openList(1);
    fixture.deleteWhere.mockResolvedValue(ok([fixture.docs[0]!]));

    const { sink } = await press(fixture, 'remove', fixture.docs[0]!._id.toString());

    expectV2Edit(sink.editReplies[0] ?? {});
    expect(panelComponents(sink.editReplies[0]).map((c) => c.custom_id?.split('|')[2])).toEqual([
      'cancel',
    ]);
  });

  it('closes the panel with a notice instead of editing content onto it', async () => {
    const fixture = openList(2);

    const { sink } = await press(fixture, 'cancel');

    expect(panelContent(sink)).toContain('replies:feed.panel.cancelled');
    expect(panelComponents(sink.editReplies[0])).toEqual([]);
    expectV2Edit(sink.editReplies[0] ?? {});
    expect(() =>
      fixture.sessions.get(fixture.session.id, { ...fixture.session.actor, messageId: message.id }),
    ).toThrow('expired');
  });

  it('returns from an editor opened on a row to the same list', async () => {
    const fixture = openList(3);
    const chosen = fixture.docs[1]!;
    fixture.find.mockResolvedValue(ok(chosen));
    const selectSink = newInteractionSink();
    await new FeedPanelSelect().execute(
      buildStringSelectInteraction({
        guild: fixture.guild,
        message,
        customId: feedPanelId(fixture.session.id, 'target'),
        values: [chosen._id.toString()],
        sink: selectSink,
      }),
      fixture.bot,
    );
    expect(fixture.session.draft.kind).toBe('filter');

    const { sink } = await press(fixture, 'cancel');

    expect(fixture.session.draft.kind).toBe('list');
    expect(panelContent(sink)).toContain('replies:feed.list_header:{"total":3}');
    expect(
      fixture.sessions.get(fixture.session.id, {
        ...fixture.session.actor,
        messageId: message.id,
      }),
    ).toBe(fixture.session);
  });

  it('reports a failure on a V2 panel as a private follow-up', async () => {
    const fixture = openList(1);
    fixture.permissions['u-1'] = [];
    const v2Message = {
      id: message.id,
      flags: { has: (flag: number) => flag === MessageFlags.IsComponentsV2 },
    };
    const sink = newInteractionSink();
    const interaction = buildButtonInteraction({
      guild: fixture.guild,
      message: v2Message as never,
      customId: feedPanelId(fixture.session.id, 'remove', fixture.docs[0]!._id.toString()),
      sink,
    });
    rejectLegacyEdits(interaction);
    await new FeedPanelButton().execute(interaction, fixture.bot);

    expect(sink.editReplies).toEqual([]);
    expect(sink.followUps[0]).toMatchObject({ flags: MessageFlags.Ephemeral });
    expect(sink.followUps[0]?.content).toContain('replies:feed.invoker_cannot_view');
  });
});
