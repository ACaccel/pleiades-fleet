/**
 * Feature ids name one interaction entry point across the audit log and
 * usage counters, so they must come from routing data only and stay
 * stable for every interaction family the router dispatches.
 */
import type { BaseInteraction } from 'discord.js';
import { describe, expect, it } from 'vitest';

import { describeInteraction } from '../../../../src/infra/discord';

type Guard =
  | 'isChatInputCommand'
  | 'isContextMenuCommand'
  | 'isButton'
  | 'isModalSubmit'
  | 'isStringSelectMenu'
  | 'isChannelSelectMenu'
  | 'isRoleSelectMenu'
  | 'isAutocomplete';

const GUARDS: readonly Guard[] = [
  'isChatInputCommand',
  'isContextMenuCommand',
  'isButton',
  'isModalSubmit',
  'isStringSelectMenu',
  'isChannelSelectMenu',
  'isRoleSelectMenu',
  'isAutocomplete',
];

/** An interaction answering `true` only to `guard`, with the given fields. */
const fake = (guard: Guard | undefined, fields: Record<string, unknown> = {}): BaseInteraction =>
  Object.fromEntries([
    ...GUARDS.map((name) => [name, () => name === guard]),
    ...Object.entries(fields),
  ]) as unknown as BaseInteraction;

const slash = (commandName: string, group: string | null, sub: string | null): BaseInteraction =>
  fake('isChatInputCommand', {
    commandName,
    options: {
      getSubcommandGroup: () => group,
      getSubcommand: () => sub,
      getString: () => 'secret value',
    },
  });

describe('describeInteraction', () => {
  it.each([
    { name: 'talk', group: null, sub: null, feature: 'cmd:/talk' },
    { name: 'level', group: null, sub: 'detail', feature: 'cmd:/level detail' },
    { name: 'ai', group: 'whitelist', sub: 'add', feature: 'cmd:/ai whitelist add' },
  ])('names a slash command by its full path: $feature', ({ name, group, sub, feature }) => {
    expect(describeInteraction(slash(name, group, sub))).toEqual({ kind: 'chat_input', feature });
  });

  it('never includes option values in a command id', () => {
    expect(describeInteraction(slash('talk', null, null))?.feature).not.toContain('secret');
  });

  it('names a context menu by its registered name', () => {
    expect(
      describeInteraction(fake('isContextMenuCommand', { commandName: 'Get avatar' })),
    ).toEqual({ kind: 'context_menu', feature: 'ctx:Get avatar' });
  });

  it.each([
    { guard: 'isButton', kind: 'button', feature: 'btn:giveaway' },
    { guard: 'isModalSubmit', kind: 'modal', feature: 'modal:giveaway' },
    { guard: 'isStringSelectMenu', kind: 'string_select', feature: 'select:giveaway' },
    { guard: 'isChannelSelectMenu', kind: 'channel_select', feature: 'select:giveaway' },
    { guard: 'isRoleSelectMenu', kind: 'role_select', feature: 'select:giveaway' },
  ] as const)('names a $kind by its custom-ID prefix only', ({ guard, kind, feature }) => {
    const interaction = fake(guard, { customId: 'giveaway|join|123456' });
    expect(describeInteraction(interaction)).toEqual({ kind, feature });
  });

  it('returns undefined for interactions the router does not dispatch', () => {
    expect(describeInteraction(fake('isAutocomplete', { commandName: 'feed' }))).toBeUndefined();
    expect(describeInteraction(fake(undefined))).toBeUndefined();
  });
});
