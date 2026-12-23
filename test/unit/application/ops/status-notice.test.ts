/** Operator status notices: one marked line per check, coloured by the worst one. */
import { afterEach, describe, expect, it } from 'vitest';

import {
  opsRecoveryFailedMessage,
  opsStatusMessage,
  rebootChecks,
  worstOpsState,
} from '../../../../src/application/ops/status-notice';
import { bindTranslator } from '../../../../src/core/i18n';
import { EMBED_COLORS } from '../../../../src/infra/discord/presentation-colors';
import { resetStatusMarks, syncStatusMarks } from '../../../../src/infra/discord/status-marks';
import { spyLogger } from '../../../fixtures/runtime';
import { echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { expectV2Payload, texts } from '../../../fixtures/discord/v2-card';

afterEach(() => resetStatusMarks());

describe('ops status notices', () => {
  it('marks lines with the synced status emoji', async () => {
    await syncStatusMarks(
      {
        list: async () => [],
        create: async (name) => ({ id: '7', name }),
        delete: async () => undefined,
      },
      spyLogger(),
    );
    const [card] = expectV2Payload(opsStatusMessage('Booted', [{ state: 'warning', text: 'a' }]));
    expect(texts([card!])).toEqual(['## Booted\n<:status_warning_v1:7> a']);
  });

  it('ranks failed over warning over ok', () => {
    expect(worstOpsState([])).toBe('ok');
    expect(
      worstOpsState([
        { state: 'warning', text: '' },
        { state: 'ok', text: '' },
      ]),
    ).toBe('warning');
    expect(
      worstOpsState([
        { state: 'failed', text: '' },
        { state: 'warning', text: '' },
      ]),
    ).toBe('failed');
  });

  it('renders one marked line per check without pings', () => {
    const message = opsStatusMessage('Booted', [
      { state: 'ok', text: 'a' },
      { state: 'failed', text: '<@1> b' },
    ]);
    expect(message.allowedMentions).toEqual({ parse: [] });
    const [card] = expectV2Payload(message);
    expect(card?.accent_color).toBe(EMBED_COLORS.error);
    expect(texts([card!])).toEqual(['## Booted\n🟢 a\n🔴 <@1> b']);
    expect(expectV2Payload(opsStatusMessage('Fine', []))[0]?.accent_color).toBe(
      EMBED_COLORS.success,
    );
  });

  it('stays within the text limit with many checks', () => {
    const checks = Array.from({ length: 500 }, (_, index) => ({
      state: 'ok' as const,
      text: `check ${index} ${'x'.repeat(20)}`,
    }));
    expect(texts(expectV2Payload(opsStatusMessage('Many', checks)))[0]).toMatch(/… \+\d+$/);
  });

  it.each(['giveaway', 'temp_role'] as const)('reports a %s recovery failure', (feature) => {
    const t = bindTranslator(echoTranslatorWithParams());
    expect(texts(expectV2Payload(opsRecoveryFailedMessage(t, feature, 3)))).toEqual([
      [
        `## replies:${feature}.recovery_title`,
        '🔴 replies:base_bot.recovery_read_failed:{"attempts":3}',
        `🟡 replies:${feature}.recovery_effect`,
      ].join('\n'),
    ]);
  });

  it('reports each startup check of a reboot', () => {
    const t = bindTranslator(echoTranslatorWithParams());
    expect(rebootChecks(t, { commands: 4 })).toEqual([
      { state: 'ok', text: 'replies:base_bot.reboot_commands:{"count":4}' },
    ]);
    expect(
      rebootChecks(t, {
        database: { kind: 'disabled', traceId: 'abc123' },
        settingsLoaded: false,
        commands: 1,
      }).map((check) => [check.state, check.text]),
    ).toEqual([
      ['failed', 'replies:base_bot.reboot_database_disabled:{"traceId":"abc123"}'],
      ['warning', 'replies:base_bot.reboot_settings_pending'],
      ['ok', 'replies:base_bot.reboot_commands:{"count":1}'],
    ]);
    expect(
      rebootChecks(t, { database: { kind: 'pending' }, settingsLoaded: true, commands: 0 }).map(
        (check) => check.state,
      ),
    ).toEqual(['warning', 'ok', 'ok']);
    expect(rebootChecks(t, { database: { kind: 'connected' }, commands: 0 })[0]?.text).toBe(
      'replies:base_bot.reboot_database_ok',
    );
  });
});
