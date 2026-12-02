import { describe, expect, it } from 'vitest';
import { DiscordAPIError } from 'discord.js';

import { isUnknownMemberError } from '../../../../src/infra/discord/unknown-member';

const discordError = (code: number): DiscordAPIError =>
  new DiscordAPIError({ message: 'x', code }, code, 404, 'GET', 'https://discord.test/member', {});

describe('isUnknownMemberError', () => {
  it.each([10007, 10013])('recognises %i as a user outside the guild', (code) => {
    expect(isUnknownMemberError(discordError(code))).toBe(true);
  });

  it.each([
    ['another Discord code', discordError(50013)],
    ['a network error', new Error('socket hang up')],
    ['a non-object', 'Unknown Member'],
    ['null', null],
  ])('does not treat %s as a missing member', (_name, error) => {
    expect(isUnknownMemberError(error)).toBe(false);
  });
});
