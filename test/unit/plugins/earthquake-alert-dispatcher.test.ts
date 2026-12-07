/**
 * Early-warning delivery: a new quake posts a plain-text line and a V2 card
 * to every guild that opted into alerts in `/settings`, pinging the role only from
 * the line and only from the configured local intensity (default 4); updates
 * for the same quake edit both messages, and the first update to reach the
 * threshold pings once through a reply line. Racing alerts are serialized, a
 * deleted line replaces the pair, a missing card is sent again, and per-guild
 * failures stay isolated.
 */
import { describe, expect, it, vi, type Mock } from 'vitest';
import { ChannelType, MessageFlags, RESTJSONErrorCodes } from 'discord.js';

import type { GuildSettingsRuntime, GuildSettingsSnapshot } from '../../../src/core/guild-settings';
import { createFakeClock } from '../../../src/core/time';
import { EARTHQUAKE_REPORT_COLORS } from '../../../src/infra/discord/presentation-colors';
import {
  createAlertDispatcher,
  distanceKm,
  EVENT_WINDOW_MS,
} from '../../../src/plugins/earthquake/internal/alert-dispatcher';
import type {
  EarthquakeAlert,
  Intensity,
} from '../../../src/plugins/earthquake/internal/alert-request';
import { echoTranslatorWithParams } from '../../fixtures/discord/bot-fake';
import { spyLogger } from '../../fixtures/runtime';
import { buildFakeClient } from '../../fixtures/discord/client-builder';

const ALERT: EarthquakeAlert = {
  epicenterLat: 23.85,
  epicenterLon: 120.82,
  depthKm: 10,
  magnitude: 5.1,
  maxIntensity: '4',
  localIntensity: '3',
  arrivalTime: 1_800_000_000,
  remainingSeconds: 20,
};

interface FakeMessage {
  readonly edit: Mock;
  readonly reply: Mock;
  readonly delete: Mock;
}

interface FakeGuild {
  readonly send: Mock;
  /** Every message sent, lines and cards alike, in order. */
  readonly messages: FakeMessage[];
  /** Messages sent as plain-text lines. */
  readonly lines: () => FakeMessage[];
  /** Messages sent as V2 cards. */
  readonly cards: () => FakeMessage[];
}

const isCardPayload = (payload: unknown): boolean =>
  (payload as { flags?: unknown }).flags === MessageFlags.IsComponentsV2;

const buildGuildChannel = (guildId: string): { channel: unknown; guild: FakeGuild } => {
  const messages: FakeMessage[] = [];
  const kinds: boolean[] = [];
  const send = vi.fn(async (payload: unknown) => {
    const message = {
      edit: vi.fn(async () => ({})),
      reply: vi.fn(async () => ({})),
      delete: vi.fn(async () => ({})),
    };
    messages.push(message);
    kinds.push(isCardPayload(payload));
    return message;
  });
  return {
    channel: {
      id: `channel-${guildId}`,
      guildId,
      type: ChannelType.GuildText,
      isSendable: () => true,
      permissionsFor: () => ({ has: () => true }),
      send,
    },
    guild: {
      send,
      messages,
      lines: () => messages.filter((_, i) => kinds[i] === false),
      cards: () => messages.filter((_, i) => kinds[i] === true),
    },
  };
};

interface Harness {
  readonly dispatcher: ReturnType<typeof createAlertDispatcher>;
  readonly clock: ReturnType<typeof createFakeClock>;
  readonly guilds: Record<string, FakeGuild>;
  readonly logger: ReturnType<typeof spyLogger>;
  readonly client: { ready: boolean };
  readonly usage: { readonly record: Mock; readonly recordMessage: Mock };
}

/** Guild `a` has the channel and role, `b` the channel only, `c` neither. */
const setup = (pingThreshold: Intensity = '4'): Harness => {
  const a = buildGuildChannel('a');
  const b = buildGuildChannel('b');
  const channels: Record<string, unknown> = { a: a.channel, b: b.channel };
  // Each server's `/settings` earthquake preferences: `c` has not opted in.
  const snapshots = new Map(
    ['a', 'b', 'c'].map((id) => [
      id,
      {
        settings: {
          earthquake: {
            alertsEnabled: id !== 'c',
            reportsEnabled: false,
            channelId: id === 'c' ? null : `channel-${id}`,
            roleId: id === 'a' ? 'role-a' : null,
          },
        },
      } as unknown as GuildSettingsSnapshot,
    ]),
  );
  const settings: GuildSettingsRuntime = {
    get: (guildId) => snapshots.get(guildId),
    isEnabled: () => false,
  };
  const fakeGuild = (id: string) => ({
    id,
    channels: { fetch: async () => channels[id] ?? null },
    roles: { fetch: async (roleId: string) => ({ id: roleId, guild: { id } }) },
    members: { me: {}, fetchMe: async () => ({}) },
  });
  const clock = createFakeClock(1_800_000_000_000 - 20_000);
  const logger = spyLogger();
  const state = { ready: true };
  const client = buildFakeClient({
    isReady: () => state.ready,
    guilds: { cache: new Map(['a', 'b', 'c'].map((id) => [id, fakeGuild(id)])) },
  });
  const usage = { record: vi.fn(), recordMessage: vi.fn() };
  const dispatcher = createAlertDispatcher({
    client,
    settings,
    translator: echoTranslatorWithParams(),
    clock,
    logger,
    pingThreshold,
    usage,
  });
  return { dispatcher, clock, logger, guilds: { a: a.guild, b: b.guild }, client: state, usage };
};

const lastPayload = (mock: Mock): Record<string, unknown> =>
  mock.mock.calls.at(-1)?.[0] as Record<string, unknown>;

const payloads = (mock: Mock): Record<string, unknown>[] =>
  mock.mock.calls.map((call) => call[0] as Record<string, unknown>);

const unknownMessage = (): Error =>
  Object.assign(new Error('Unknown Message'), { code: RESTJSONErrorCodes.UnknownMessage });

describe('distanceKm', () => {
  it('measures great-circle distance', () => {
    expect(distanceKm({ lat: 0, lon: 0 }, { lat: 0, lon: 0 })).toBe(0);
    // One degree of latitude is about 111 km.
    expect(distanceKm({ lat: 23, lon: 121 }, { lat: 24, lon: 121 })).toBeCloseTo(111.2, 0);
    expect(distanceKm({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 })).toBeCloseTo(111.2, 0);
  });
});

describe('alert dispatcher', () => {
  it('posts a line then a card to every guild with the channel, pinging nobody below 4', async () => {
    const h = setup();

    const outcome = await h.dispatcher.dispatch(ALERT);

    expect(outcome).toEqual({ kind: 'delivered', created: true, pinged: false, guilds: 2 });
    expect(h.usage.record.mock.calls).toHaveLength(2);
    expect(h.usage.record.mock.calls).toEqual(
      expect.arrayContaining([
        ['a', 'earthquake:alert'],
        ['b', 'earthquake:alert'],
      ]),
    );
    for (const guild of Object.values(h.guilds)) {
      const [line, card] = payloads(guild.send);
      expect(guild.send).toHaveBeenCalledTimes(2);
      expect(line).toEqual({
        content: expect.stringContaining('replies:earthquake.alert.headline'),
        allowedMentions: { parse: [] },
      });
      expect(String(line?.['content'])).toContain('"arrival":"replies:earthquake.alert.arrival_in');
      expect(card).toMatchObject({
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      });
      expect(card).not.toHaveProperty('content');
      expect(card?.['components']).toHaveLength(1);
    }
  });

  it('pings only the role of guilds that configure one, and only from the line', async () => {
    const h = setup();

    const outcome = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' });

    expect(outcome).toEqual({ kind: 'delivered', created: true, pinged: true, guilds: 2 });
    const [line, card] = payloads(h.guilds['a']!.send);
    expect(line?.['allowedMentions']).toEqual({ roles: ['role-a'] });
    expect(String(line?.['content'])).toMatch(/^<@&role-a> /);
    expect(card?.['allowedMentions']).toEqual({ parse: [] });
    expect(JSON.stringify(card?.['components'])).not.toContain('<@&');
    expect(payloads(h.guilds['b']!.send)[0]?.['allowedMentions']).toEqual({ parse: [] });
  });

  it('edits both messages for an update of the same quake, without pinging', async () => {
    const h = setup();
    await h.dispatcher.dispatch({ ...ALERT, localIntensity: '5-' });
    h.clock.advance(30_000);

    const outcome = await h.dispatcher.dispatch({
      ...ALERT,
      epicenterLat: 24.1,
      localIntensity: '5+',
    });

    expect(outcome).toEqual({ kind: 'delivered', created: false, pinged: false, guilds: 2 });
    // An update edits the posted alert; only the first post counts.
    expect(h.usage.record).toHaveBeenCalledTimes(2);
    const a = h.guilds['a']!;
    expect(a.send).toHaveBeenCalledTimes(2);
    const [line] = a.lines();
    const [card] = a.cards();
    const lineEdit = lastPayload(line!.edit);
    expect(lineEdit['allowedMentions']).toEqual({ parse: [] });
    expect(lineEdit).not.toHaveProperty('embeds');
    // The role stays in the text of a line that pinged, but the edit cannot ping.
    expect(String(lineEdit['content'])).toMatch(/^<@&role-a> /);
    // The arrival has passed by now, so the line says so instead of a countdown.
    expect(String(lineEdit['content'])).toContain('replies:earthquake.alert.arrived');
    const cardEdit = lastPayload(card!.edit);
    expect(cardEdit).toMatchObject({
      content: '',
      embeds: [],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(JSON.stringify(cardEdit['components'])).toContain('footer_updated');
    expect(line!.reply).not.toHaveBeenCalled();
  });

  it('pings once by reply line when an update first reaches the threshold', async () => {
    const h = setup();
    await h.dispatcher.dispatch(ALERT);
    h.clock.advance(10_000);

    const first = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' });
    h.clock.advance(10_000);
    const second = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '5-' });

    expect(first).toEqual({ kind: 'delivered', created: false, pinged: true, guilds: 2 });
    expect(second).toEqual({ kind: 'delivered', created: false, pinged: false, guilds: 2 });
    const line = h.guilds['a']!.lines()[0]!;
    expect(line.reply).toHaveBeenCalledOnce();
    expect(lastPayload(line.reply)).toEqual({
      content: expect.stringMatching(/^<@&role-a> .*upgraded/),
      allowedMentions: { roles: ['role-a'], repliedUser: false },
    });
    // The card is still edited for the update, and the edits never ping.
    expect(h.guilds['a']!.cards()[0]!.edit).toHaveBeenCalledTimes(2);
    expect(lastPayload(line.edit)['allowedMentions']).toEqual({ parse: [] });
    // The guild without a role is never pinged.
    expect(h.guilds['b']!.lines()[0]!.reply).not.toHaveBeenCalled();
  });

  it('sends the upgrade ping before the card edit, which it does not wait for', async () => {
    const h = setup();
    await h.dispatcher.dispatch(ALERT);
    const line = h.guilds['a']!.lines()[0]!;
    const card = h.guilds['a']!.cards()[0]!;
    card.edit.mockRejectedValueOnce(new Error('Missing Access'));

    const outcome = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' });

    expect(outcome).toEqual({ kind: 'delivered', created: false, pinged: true, guilds: 2 });
    expect(line.reply.mock.invocationCallOrder[0]).toBeLessThan(
      card.edit.mock.invocationCallOrder[0]!,
    );
    expect(h.logger.error).toHaveBeenCalled();
    // A card edit refused for another reason does not post a second card.
    expect(h.guilds['a']!.send).toHaveBeenCalledTimes(2);
  });

  it('still edits the card when the upgrade ping fails', async () => {
    const h = setup();
    await h.dispatcher.dispatch(ALERT);
    h.guilds['a']!.lines()[0]!.reply.mockRejectedValueOnce(new Error('Missing Permissions'));

    const outcome = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' });

    expect(outcome).toMatchObject({ pinged: false });
    expect(h.guilds['a']!.cards()[0]!.edit).toHaveBeenCalledOnce();
    expect(h.logger.error).toHaveBeenCalled();
  });

  it.each([
    ['after the event window', EVENT_WINDOW_MS + 1, ALERT.epicenterLat],
    ['for an epicenter more than 100 km away', 1_000, ALERT.epicenterLat + 1],
  ])('starts a new event %s', async (_label, delay, lat) => {
    const h = setup();
    await h.dispatcher.dispatch(ALERT);
    h.clock.advance(delay);

    const outcome = await h.dispatcher.dispatch({ ...ALERT, epicenterLat: lat });

    expect(outcome).toMatchObject({ created: true });
    expect(h.guilds['a']!.lines()).toHaveLength(2);
    expect(h.guilds['a']!.cards()).toHaveLength(2);
  });

  it('measures the window from the latest alert of the event', async () => {
    const h = setup();
    await h.dispatcher.dispatch(ALERT);
    for (let i = 0; i < 3; i += 1) {
      h.clock.advance(EVENT_WINDOW_MS - 1_000);
      await h.dispatcher.dispatch(ALERT);
    }
    expect(h.guilds['a']!.send).toHaveBeenCalledTimes(2);
  });

  it('serializes racing alerts so one quake posts once', async () => {
    const h = setup();

    const outcomes = await Promise.all([
      h.dispatcher.dispatch(ALERT),
      h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' }),
    ]);

    expect(outcomes.map((o) => o.kind === 'delivered' && o.created)).toEqual([true, false]);
    expect(h.guilds['a']!.send).toHaveBeenCalledTimes(2);
    expect(h.guilds['a']!.lines()[0]!.reply).toHaveBeenCalledOnce();
  });

  it('replaces the pair for a guild whose line was deleted', async () => {
    const h = setup();
    await h.dispatcher.dispatch(ALERT);
    const [oldLine] = h.guilds['a']!.lines();
    const [oldCard] = h.guilds['a']!.cards();
    oldLine!.edit.mockRejectedValueOnce(unknownMessage());

    const outcome = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' });

    expect(outcome).toEqual({ kind: 'delivered', created: false, pinged: true, guilds: 2 });
    // The old card goes with its line; the new line carries the ping itself.
    expect(oldCard!.delete).toHaveBeenCalledOnce();
    expect(oldCard!.edit).not.toHaveBeenCalled();
    expect(h.guilds['a']!.send).toHaveBeenCalledTimes(4);
    expect(payloads(h.guilds['a']!.send)[2]?.['allowedMentions']).toEqual({ roles: ['role-a'] });
    expect(oldLine!.reply).not.toHaveBeenCalled();

    // Later updates edit the replacements.
    await h.dispatcher.dispatch(ALERT);
    expect(h.guilds['a']!.lines()[1]!.edit).toHaveBeenCalledOnce();
    expect(h.guilds['a']!.cards()[1]!.edit).toHaveBeenCalledOnce();
  });

  it('does not repost when a line edit fails for another reason', async () => {
    const h = setup();
    await h.dispatcher.dispatch(ALERT);
    h.guilds['a']!.lines()[0]!.edit.mockRejectedValueOnce(new Error('Missing Access'));

    const outcome = await h.dispatcher.dispatch(ALERT);

    expect(outcome).toMatchObject({ guilds: 1 });
    expect(h.guilds['a']!.send).toHaveBeenCalledTimes(2);
    expect(h.logger.error).toHaveBeenCalled();
  });

  it('keeps the line when the card cannot be sent, and sends the card on the next update', async () => {
    const h = setup();
    const a = h.guilds['a']!;
    a.send.mockImplementationOnce(async () => ({
      edit: vi.fn(async () => ({})),
      reply: vi.fn(async () => ({})),
      delete: vi.fn(async () => ({})),
    }));
    a.send.mockRejectedValueOnce(new Error('Missing Permissions'));

    const outcome = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' });

    // The line went out and pinged; only the card is missing.
    expect(outcome).toEqual({ kind: 'delivered', created: true, pinged: true, guilds: 2 });
    expect(a.send).toHaveBeenCalledTimes(2);
    expect(h.logger.error).toHaveBeenCalled();

    h.clock.advance(5_000);
    await h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' });

    expect(a.send).toHaveBeenCalledTimes(3);
    expect(lastPayload(a.send)).toMatchObject({
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  });

  it('sends a new card when the stored card was deleted', async () => {
    const h = setup();
    await h.dispatcher.dispatch(ALERT);
    h.guilds['a']!.cards()[0]!.edit.mockRejectedValueOnce(unknownMessage());

    await h.dispatcher.dispatch(ALERT);

    expect(h.guilds['a']!.lines()).toHaveLength(1);
    expect(h.guilds['a']!.cards()).toHaveLength(2);
  });

  it('isolates a guild that cannot be posted to', async () => {
    const h = setup();
    h.guilds['a']!.send.mockRejectedValueOnce(new Error('Missing Permissions'));

    const outcome = await h.dispatcher.dispatch(ALERT);

    expect(outcome).toEqual({ kind: 'delivered', created: true, pinged: false, guilds: 1 });
    expect(h.guilds['b']!.send).toHaveBeenCalledTimes(2);
    // Without its line, guild a gets no card either.
    expect(h.guilds['a']!.send).toHaveBeenCalledOnce();

    // The next update posts the guild that missed the first alert.
    await h.dispatcher.dispatch(ALERT);
    expect(h.guilds['a']!.send).toHaveBeenCalledTimes(3);
  });

  it('pings, colours and upgrades from a configured threshold of 5-', async () => {
    const h = setup('5-');

    const first = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '4' });
    expect(first).toEqual({ kind: 'delivered', created: true, pinged: false, guilds: 2 });
    const [line, card] = payloads(h.guilds['a']!.send);
    expect(line?.['allowedMentions']).toEqual({ parse: [] });
    expect(JSON.stringify(card?.['components'])).toContain(
      `"accent_color":${EARTHQUAKE_REPORT_COLORS.orange}`,
    );

    h.clock.advance(10_000);
    const upgraded = await h.dispatcher.dispatch({ ...ALERT, localIntensity: '5-' });

    expect(upgraded).toEqual({ kind: 'delivered', created: false, pinged: true, guilds: 2 });
    expect(h.guilds['a']!.lines()[0]!.reply).toHaveBeenCalledOnce();
    expect(JSON.stringify(lastPayload(h.guilds['a']!.cards()[0]!.edit)['components'])).toContain(
      `"accent_color":${EARTHQUAKE_REPORT_COLORS.red}`,
    );
  });

  it('reports a client that is not ready without touching any channel', async () => {
    const h = setup();
    h.client.ready = false;

    await expect(h.dispatcher.dispatch(ALERT)).resolves.toEqual({ kind: 'not_ready' });
    expect(h.guilds['a']!.send).not.toHaveBeenCalled();
  });
});
