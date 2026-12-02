/**
 * Roll calls ping each called member once, accept check-ins only from
 * them, and record attendance on their activity exactly once.
 */
import { MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import { err, ok } from '../../../src/core/result';
import type { BoundTranslate } from '../../../src/core/i18n';
import { EMBED_COLORS } from '../../../src/infra/discord/presentation-colors';
import {
  V2_MAX_COMPONENTS,
  V2_MAX_TEXT_LENGTH,
  countV2Components,
  v2TextLength,
} from '../../../src/infra/discord/v2';
import { databaseErrorFrom } from '../../../src/persistence/error-translator';
import {
  checkIn,
  closeRollCall,
  renderRollCall,
  rollCallLine,
  startRollCall,
  type RollCallDeps,
} from '../../../src/application/roll-call/roll-call';
import { echoTranslator } from '../../fixtures/runtime';
import {
  cardAccent,
  cardButtonIds,
  cardText,
  textBesideButton,
} from '../../fixtures/discord/v2-card';
import { CardRefreshCoalescer } from '../../../src/core/scheduling';

const GUILD = 'g1';

const build = (stored: Record<string, unknown>) => {
  const edit = vi.fn(async (_options: unknown) => undefined);
  let sent = 0;
  const send = vi.fn(async (_options: unknown) => {
    sent += 1;
    return { id: sent === 1 ? 'line1' : 'card1', delete: vi.fn(async () => undefined) };
  });
  const channel = {
    id: 'c1',
    isSendable: () => true,
    send,
    messages: { fetch: vi.fn(async () => ({ edit })) },
  };
  const rollCall = {
    create: vi.fn(async () => ok({ message_id: 'm1', ...stored })),
    findByMessageId: vi.fn(async () => ok({ message_id: 'm1', channel_id: 'c1', ...stored })),
    checkIn: vi.fn(async () => ok(false)),
    close: vi.fn(async () => ok(true)),
  };
  const activity = {
    addAttendance: vi.fn(async () => ok(true)),
    findByActivityId: vi.fn(async () => ok(undefined)),
  };
  const guild = { id: GUILD, channels: { cache: new Map([['c1', channel]]) } };
  const deps = {
    client: { guilds: { cache: new Map([[GUILD, guild]]) }, channels: { fetch: vi.fn() } },
    registry: {
      getRepos: () => ({ rollCall, activity }),
      getChannel: () => undefined,
      listGuildIds: () => [],
    },
    jobMap: new Map(),
    cardRefresher: new CardRefreshCoalescer(),
    logger: { error: vi.fn(), warn: vi.fn() },
    translator: echoTranslator(),
  } as unknown as RollCallDeps;
  return { deps, rollCall, activity, send, edit, guild, channel };
};

const base = { targets: ['u1', 'u2'], present: [], closed: false, creator_id: 'caller' };

describe('roll calls', () => {
  const start = (deps: RollCallDeps, guild: unknown, channel: unknown) =>
    startRollCall(deps, {
      guild: guild as never,
      channel: channel as never,
      creatorId: 'caller',
      targets: ['u1', 'u2'],
      persona: 'Bot',
    });

  it('pings the called members once, in a plain line before a card that pings nobody', async () => {
    const { deps, send, guild, channel, rollCall } = build(base);

    expect(await start(deps, guild, channel)).toBe('started');

    expect(send).toHaveBeenCalledTimes(2);
    const line = send.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(line).toEqual({
      content: 'replies:roll_call.call_line_no_deadline',
      allowedMentions: { parse: [], users: ['u1', 'u2'] },
    });
    const card = send.mock.calls[1]?.[0] as Record<string, unknown>;
    expect(card).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(card).not.toHaveProperty('content');
    expect(rollCall.create).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: 'card1', line_message_id: 'line1' }),
    );
  });

  it('withdraws the line when the card cannot be sent', async () => {
    const { deps, send, guild, channel, rollCall } = build(base);
    const lineDelete = vi.fn(async () => undefined);
    send.mockResolvedValueOnce({ id: 'line1', delete: lineDelete });
    send.mockRejectedValueOnce(new Error('card refused'));

    await expect(start(deps, guild, channel)).rejects.toThrow('card refused');

    expect(lineDelete).toHaveBeenCalled();
    expect(rollCall.create).not.toHaveBeenCalled();
  });

  it('withdraws the line and the card when the record cannot be stored', async () => {
    const { deps, send, guild, channel, rollCall } = build(base);
    rollCall.create.mockResolvedValueOnce(
      err(databaseErrorFrom(new Error('down'), { operation: 't' })) as never,
    );

    await expect(start(deps, guild, channel)).rejects.toThrow();

    const [line, card] = await Promise.all(send.mock.results.map((result) => result.value));
    expect(line.delete).toHaveBeenCalled();
    expect(card.delete).toHaveBeenCalled();
  });

  it('converts a legacy roll call to the card on its next edit without pinging', async () => {
    const { deps, rollCall, edit } = build(base);
    rollCall.checkIn.mockResolvedValueOnce(ok(true));

    expect(await checkIn(deps, GUILD, 'm1', 'u1')).toBe('checked_in');

    await vi.waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    expect(edit).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '',
        embeds: [],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      }),
    );
  });

  it('explains why a check-in changed nothing', async () => {
    const { deps, rollCall } = build(base);

    expect(await checkIn(deps, GUILD, 'm1', 'stranger')).toBe('not_called');
    rollCall.findByMessageId.mockResolvedValueOnce(
      ok({ ...base, present: ['u1'], message_id: 'm1', channel_id: 'c1' }) as never,
    );
    expect(await checkIn(deps, GUILD, 'm1', 'u1')).toBe('already');
    rollCall.checkIn.mockResolvedValueOnce(ok(true));
    expect(await checkIn(deps, GUILD, 'm1', 'u2')).toBe('checked_in');
  });

  it('coalesces a burst of check-ins into a leading and a trailing edit of the stored list', async () => {
    vi.useFakeTimers();
    try {
      const { deps, rollCall, edit } = build(base);
      rollCall.checkIn.mockResolvedValue(ok(true));
      for (const userId of ['u1', 'u2']) {
        expect(await checkIn(deps, GUILD, 'm1', userId)).toBe('checked_in');
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(edit).toHaveBeenCalledTimes(1);

      rollCall.findByMessageId.mockResolvedValue(
        ok({ ...base, present: ['u1', 'u2'], message_id: 'm1', channel_id: 'c1' }) as never,
      );
      await vi.advanceTimersByTimeAsync(3_000);
      expect(edit).toHaveBeenCalledTimes(2);
      const latest = edit.mock.calls[1]?.[0] as { components: unknown[] };
      expect(cardText(latest.components)).toContain('✅ <@u1>\n✅ <@u2>');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(edit).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes after a redraw in flight and drops the pending one, so the closed card stays', async () => {
    vi.useFakeTimers();
    try {
      const { deps, rollCall, edit } = build(base);
      rollCall.checkIn.mockResolvedValue(ok(true));
      let release: () => void = () => undefined;
      edit.mockImplementationOnce(
        () => new Promise<undefined>((resolve) => (release = () => resolve(undefined))),
      );
      await checkIn(deps, GUILD, 'm1', 'u1');
      await checkIn(deps, GUILD, 'm1', 'u2');

      const closedDoc = { ...base, closed: true, message_id: 'm1', channel_id: 'c1' };
      rollCall.findByMessageId.mockResolvedValue(ok(closedDoc) as never);
      const closing = closeRollCall(deps, GUILD, 'm1');
      await vi.advanceTimersByTimeAsync(0);
      expect(edit).toHaveBeenCalledTimes(1);
      release();
      expect(await closing).toBe(true);
      await vi.advanceTimersByTimeAsync(10_000);

      expect(edit).toHaveBeenCalledTimes(2);
      const last = edit.mock.calls[1]?.[0] as { components: unknown[] };
      expect(cardButtonIds(last.components)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('records attendance on the activity once', async () => {
    const { deps, rollCall, activity } = build({ ...base, present: ['u1'], activity_id: 'a1' });

    expect(await closeRollCall(deps, GUILD, 'm1')).toBe(true);
    rollCall.close.mockResolvedValueOnce(ok(false));
    expect(await closeRollCall(deps, GUILD, 'm1')).toBe(false);

    expect(activity.addAttendance).toHaveBeenCalledTimes(1);
    expect(activity.addAttendance).toHaveBeenCalledWith(
      'a1',
      expect.objectContaining({ present: ['u1'], total: 2 }),
    );
  });
});

const t = ((key: string, params?: Record<string, unknown>) =>
  params === undefined ? key : `${key}:${JSON.stringify(params)}`) as BoundTranslate;

describe('roll-call card', () => {
  const view = {
    targets: ['u1', 'u2', 'u3'],
    present: ['u2'],
    closed: false,
    creator_id: 'caller',
    persona: 'Bot',
    deadline: Date.UTC(2026, 11, 2, 12),
  };

  it('shows each called member once with their check-in mark', () => {
    const text = cardText(renderRollCall(view, t));

    expect(text).toContain('⬜ <@u1>\n✅ <@u2>\n⬜ <@u3>');
    expect(text.match(/<@u2>/g)).toHaveLength(1);
  });

  it('puts the counts beside check-in and the caller and deadline beside close', () => {
    const card = renderRollCall(view, t);

    expect(cardButtonIds(card)).toEqual(['roll_call|checkin', 'roll_call|close']);
    expect(textBesideButton(card, 'roll_call|checkin')).toBe(
      'replies:roll_call.line_counts_open:{"present":1,"total":3,"absent":2}',
    );
    const beside = textBesideButton(card, 'roll_call|close') ?? '';
    expect(beside).toContain('<@caller>');
    expect(beside).toContain('replies:roll_call.line_deadline');
    expect(cardAccent(card)).toBe(EMBED_COLORS.info);
  });

  it('drops the buttons once closed and counts the absent', () => {
    const card = renderRollCall({ ...view, closed: true }, t);

    expect(cardButtonIds(card)).toEqual([]);
    expect(cardText(card)).toContain(
      'replies:roll_call.line_counts_closed:{"present":1,"total":3,"absent":2}',
    );
    expect(cardText(card)).toContain('replies:roll_call.footer_closed');
    expect(cardAccent(card)).toBe(EMBED_COLORS.neutral);
  });

  it('stays within the V2 limits at the largest roll call', () => {
    const targets = Array.from({ length: 50 }, (_, i) => `1${String(i).padStart(18, '0')}`);
    const card = renderRollCall({ ...view, targets, present: targets.slice(0, 25) }, t);

    expect(cardText(card).match(/<@1\d{18}>/g)).toHaveLength(50);
    expect(v2TextLength(card)).toBeLessThanOrEqual(V2_MAX_TEXT_LENGTH);
    expect(countV2Components(card)).toBeLessThanOrEqual(V2_MAX_COMPONENTS);
  });

  it('names the caller and deadline in the pinging line', () => {
    expect(rollCallLine(view, t)).toMatch(
      /^replies:roll_call\.call_line:\{"mentions":"<@u1> <@u2> <@u3>","caller":"<@caller>","deadline":"<t:\d+:R>"\}$/,
    );
    expect(rollCallLine({ ...view, deadline: undefined }, t)).toBe(
      'replies:roll_call.call_line_no_deadline:{"mentions":"<@u1> <@u2> <@u3>","caller":"<@caller>"}',
    );
  });
});
