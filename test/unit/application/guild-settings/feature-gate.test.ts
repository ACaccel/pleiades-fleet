import { describe, expect, it } from 'vitest';
import { featureForInteraction } from '../../../../src/application/guild-settings/feature-gate';
import {
  buildButtonInteraction,
  buildChatInputInteraction,
  buildModalSubmitInteraction,
} from '../../../fixtures/discord/interaction-builder';

describe('guild feature creation gates', () => {
  it.each([
    ['activity', 'create', undefined, 'activities'],
    ['giveaway', 'create', undefined, 'giveaways'],
    ['announce', 'create', undefined, 'announcements'],
    ['role', 'create', 'temp', 'temp_roles'],
    ['role', 'panel', undefined, 'role_panels'],
    ['thread', 'ban', undefined, 'thread_management'],
    ['thread', 'add', 'manager', 'thread_management'],
    ['traffic', 'overview', undefined, 'reports'],
    ['activity', 'rollcall', undefined, 'roll_call'],
    ['level', 'detail', undefined, 'reports'],
    ['vote', 'timeout', undefined, 'moderation_vote'],
    ['fun', 'gay', undefined, 'entertainment'],
    ['fun', 'score', undefined, 'entertainment'],
    ['talk', undefined, undefined, 'talk'],
    ['reply', 'add', undefined, 'auto_reply'],
  ] as const)(
    'gates %s %s through its feature',
    (commandName, subcommand, subcommandGroup, expected) => {
      expect(
        featureForInteraction(
          buildChatInputInteraction({ commandName, subcommand, subcommandGroup }),
        ),
      ).toBe(expected);
    },
  );
  it.each([
    ['activity', 'close', undefined],
    ['activity', 'cancel', undefined],
    ['giveaway', 'cancel', undefined],
    ['level', 'sync', undefined],
    ['announce', 'manage', undefined],
    ['role', 'cancel', 'temp'],
    ['thread', 'allow', undefined],
    ['thread', 'remove', 'manager'],
    ['reply', 'list', undefined],
    ['settings', undefined, undefined],
  ] as const)(
    'preserves cleanup and configuration path %s %s',
    (commandName, subcommand, subcommandGroup) => {
      expect(
        featureForInteraction(
          buildChatInputInteraction({ commandName, subcommand, subcommandGroup }),
        ),
      ).toBeUndefined();
    },
  );
  it.each([
    ['role_panel', 'role_panels'],
    ['rollcall_targets|-', 'roll_call'],
    ['thread_users|ban', 'thread_management'],
    ['thread_users|allow', undefined],
  ] as const)('gates the %s form like its command', (customId, expected) => {
    expect(featureForInteraction(buildModalSubmitInteraction({ customId }))).toBe(expected);
  });
  it('gates both a forged creation modal and old report pagination', () => {
    expect(
      featureForInteraction(
        buildModalSubmitInteraction({ customId: 'giveaway_create|configured' }),
      ),
    ).toBe('giveaways');
    expect(featureForInteraction(buildButtonInteraction({ customId: 'level_page|1' }))).toBe(
      'reports',
    );
  });
  it('preserves existing participation while gating a new roll call', () => {
    expect(
      featureForInteraction(buildButtonInteraction({ customId: 'activity|join' })),
    ).toBeUndefined();
    expect(
      featureForInteraction(buildButtonInteraction({ customId: 'giveaway|enter' })),
    ).toBeUndefined();
    expect(featureForInteraction(buildButtonInteraction({ customId: 'activity|rollcall' }))).toBe(
      'roll_call',
    );
  });
});
