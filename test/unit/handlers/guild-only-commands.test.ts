/**
 * Commands that read guild state are hidden in DMs, where they could
 * only fail.
 */
import { describe, expect, it } from 'vitest';

import '../../../src/handlers/commands';
import { COMMAND_REGISTRY } from '../../../src/handlers/commands/registry.generated';

const GUILD_ONLY = [
  'activity',
  'ai',
  'archive',
  'change_avatar',
  'feed',
  'fun',
  'giveaway',
  'level',
  'reply',
  'role',
  'talk',
  'thread',
  'traffic',
  'vote',
] as const satisfies readonly (keyof typeof COMMAND_REGISTRY)[];

describe('guild-only commands', () => {
  it.each(GUILD_ONLY)('%s is not offered in DMs', (name) => {
    expect(new COMMAND_REGISTRY[name]().config.guildOnly).toBe(true);
  });
});
