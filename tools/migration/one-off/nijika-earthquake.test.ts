import { describe, expect, it } from 'vitest';

import { planEarthquake, routingFrom, type EarthquakeSection } from './nijika-earthquake';

const GUILD = '100000000000000001';
const CHANNEL = '200000000000000001';
const ROLE = '300000000000000001';
const OFF: EarthquakeSection = {
  alertsEnabled: false,
  reportsEnabled: false,
  channelId: null,
  roleId: null,
};
const BOTH = { alerts: true, reports: true };

describe('routingFrom', () => {
  it('reads the earthquake channel and optional role of each guild', () => {
    expect(
      routingFrom({
        commands: ['help'],
        guilds: {
          [GUILD]: { channels: { debug: '1', earthquake: CHANNEL }, roles: { earthquake: ROLE } },
          '100000000000000002': { channels: { debug: '1' } },
          '100000000000000003': { channels: { earthquake: CHANNEL } },
        },
      }),
    ).toEqual([
      { guildId: GUILD, channelId: CHANNEL, roleId: ROLE },
      { guildId: '100000000000000003', channelId: CHANNEL, roleId: undefined },
    ]);
  });

  it('returns nothing without guilds and rejects a malformed ID', () => {
    expect(routingFrom({})).toEqual([]);
    expect(() => routingFrom({ guilds: { [GUILD]: { channels: { earthquake: 'x' } } } })).toThrow();
  });
});

describe('planEarthquake', () => {
  const routing = { guildId: GUILD, channelId: CHANNEL, roleId: ROLE };

  it('turns on the feeds this deployment runs, with the channel and role', () => {
    expect(planEarthquake(routing, OFF, { alerts: true, reports: false })).toEqual({
      kind: 'write',
      section: { alertsEnabled: true, reportsEnabled: false, channelId: CHANNEL, roleId: ROLE },
    });
  });

  it('is idempotent', () => {
    const first = planEarthquake(routing, OFF, BOTH);
    if (first.kind !== 'write') throw new Error('expected a write');
    expect(planEarthquake(routing, first.section, BOTH)).toEqual({ kind: 'unchanged' });
  });

  it('keeps a channel a manager already chose', () => {
    const chosen = { ...OFF, channelId: '200000000000000009' };
    expect(planEarthquake(routing, chosen, BOTH)).toEqual({
      kind: 'kept',
      channelId: '200000000000000009',
    });
  });

  it('keeps a role a manager already chose and a switch already on', () => {
    const current = {
      ...OFF,
      reportsEnabled: true,
      channelId: CHANNEL,
      roleId: '300000000000000009',
    };
    expect(planEarthquake(routing, current, { alerts: false, reports: false })).toEqual({
      kind: 'unchanged',
    });
  });

  it('leaves the role unset without a deployment role', () => {
    expect(planEarthquake({ ...routing, roleId: undefined }, OFF, BOTH)).toMatchObject({
      section: { roleId: null },
    });
  });
});
