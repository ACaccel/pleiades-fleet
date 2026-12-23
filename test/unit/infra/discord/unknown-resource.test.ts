import { DiscordAPIError } from 'discord.js';
import { describe, expect, it } from 'vitest';

import {
  isUnknownChannelError,
  isUnknownGuildError,
  isUnknownMessageError,
} from '../../../../src/infra/discord/unknown-resource';

const discordError = (code: number, status = 404): DiscordAPIError =>
  new DiscordAPIError({ message: 'x', code }, code, status, 'GET', 'https://discord.test/x', {});

describe('unknown-resource predicates', () => {
  it.each([
    [isUnknownChannelError, 10003],
    [isUnknownGuildError, 10004],
    [isUnknownMessageError, 10008],
  ])('recognises the deletion code it names', (isGone, code) => {
    expect(isGone(discordError(code))).toBe(true);
  });

  it('keeps the three deletions apart', () => {
    expect(isUnknownChannelError(discordError(10008))).toBe(false);
    expect(isUnknownMessageError(discordError(10003))).toBe(false);
    expect(isUnknownGuildError(discordError(10003))).toBe(false);
  });

  it.each([
    ['Missing Access', discordError(50001, 403)],
    ['Missing Permissions', discordError(50013, 403)],
    ['a server error', Object.assign(new Error('Internal Server Error'), { status: 500 })],
    ['a network error', new Error('socket hang up')],
    ['a non-object', 'Unknown Channel'],
    ['null', null],
  ])('does not treat %s as a deletion', (_name, error) => {
    expect(isUnknownChannelError(error)).toBe(false);
    expect(isUnknownGuildError(error)).toBe(false);
    expect(isUnknownMessageError(error)).toBe(false);
  });
});
