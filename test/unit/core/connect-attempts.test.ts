import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import {
  CONNECT_ATTEMPT_TIMEOUT_MS,
  applyConnectAttemptTimeout,
} from '../../../src/core/connect-attempts';

describe('outbound connection attempt timeout', () => {
  const original = net.getDefaultAutoSelectFamilyAttemptTimeout();
  afterEach(() => net.setDefaultAutoSelectFamilyAttemptTimeout(original));

  it('starts from a default too short for a distant host', () => {
    // The premise of the override: if Node raises its default this far, drop it.
    expect(original).toBeLessThan(CONNECT_ATTEMPT_TIMEOUT_MS);
  });

  it('raises the attempt timeout for every socket the process opens', () => {
    applyConnectAttemptTimeout();
    expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(CONNECT_ATTEMPT_TIMEOUT_MS);
  });

  it('is safe to apply more than once', () => {
    applyConnectAttemptTimeout();
    applyConnectAttemptTimeout();
    expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(CONNECT_ATTEMPT_TIMEOUT_MS);
  });
});
