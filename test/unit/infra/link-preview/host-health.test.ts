/**
 * Unit tests for the proxy host-health memory: when a host is benched, when
 * it is asked again, and which transitions the caller is told to log.
 */
import { describe, expect, it } from 'vitest';

import { createHostHealth } from '../../../../src/infra/link-preview/host-health';

const TEN_MINUTES = 10 * 60 * 1000;

const setup = (): {
  health: ReturnType<typeof createHostHealth>;
  advance: (ms: number) => void;
} => {
  let nowMs = 1_000_000;
  return {
    health: createHostHealth(() => nowMs),
    advance: (ms) => {
      nowMs += ms;
    },
  };
};

describe('createHostHealth', () => {
  const HOSTS = ['a.example', 'b.example'];

  it('keeps a host available until its third straight transient failure', () => {
    const { health } = setup();
    expect(health.record('a.example', true)).toBeUndefined();
    expect(health.record('a.example', true)).toBeUndefined();
    expect(health.available(HOSTS)).toEqual(HOSTS);
    expect(health.record('a.example', true)).toBe('benched');
    expect(health.available(HOSTS)).toEqual(['b.example']);
  });

  it('clears the count on any considered answer', () => {
    const { health } = setup();
    health.record('a.example', true);
    health.record('a.example', true);
    expect(health.record('a.example', false)).toBeUndefined();
    health.record('a.example', true);
    health.record('a.example', true);
    expect(health.available(HOSTS)).toEqual(HOSTS);
  });

  it('asks a benched host again after ten minutes, then benches it on one more failure', () => {
    const { health, advance } = setup();
    for (let i = 0; i < 3; i += 1) health.record('a.example', true);
    advance(TEN_MINUTES - 1);
    expect(health.available(HOSTS)).toEqual(['b.example']);
    advance(1);
    expect(health.available(HOSTS)).toEqual(HOSTS);
    // The same outage is not reported twice.
    expect(health.record('a.example', true)).toBeUndefined();
    expect(health.available(HOSTS)).toEqual(['b.example']);
  });

  it('reports a recovery once, and a later outage as a new benching', () => {
    const { health, advance } = setup();
    for (let i = 0; i < 3; i += 1) health.record('a.example', true);
    advance(TEN_MINUTES);
    expect(health.record('a.example', false)).toBe('recovered');
    expect(health.record('a.example', false)).toBeUndefined();
    health.record('a.example', true);
    health.record('a.example', true);
    expect(health.record('a.example', true)).toBe('benched');
  });

  it('returns the whole list when every host is benched', () => {
    const { health } = setup();
    for (const host of HOSTS) for (let i = 0; i < 3; i += 1) health.record(host, true);
    expect(health.available(HOSTS)).toEqual(HOSTS);
  });
});
