/**
 * Operator status notices for the debug channel: one Components V2 container
 * with a heading and one marked line per check, in the colour of the worst
 * check. Nothing in it pings.
 */
import { ContainerBuilder } from 'discord.js';

import type { BoundTranslate } from '../../core/i18n';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import { V2_MAX_TEXT_LENGTH, joinWithinLimit, textBlock, v2Message } from '../../infra/discord/v2';

/** How one check turned out. */
export type OpsCheckState = 'ok' | 'warning' | 'failed';

export interface OpsCheck {
  readonly state: OpsCheckState;
  readonly text: string;
}

const MARKS: Readonly<Record<OpsCheckState, string>> = { ok: '🟢', warning: '🟡', failed: '🔴' };
const COLORS: Readonly<Record<OpsCheckState, number>> = {
  ok: EMBED_COLORS.success,
  warning: EMBED_COLORS.warning,
  failed: EMBED_COLORS.error,
};
const SEVERITY: readonly OpsCheckState[] = ['ok', 'warning', 'failed'];

/** The worst state among `checks`; no checks count as `ok`. */
export const worstOpsState = (checks: readonly OpsCheck[]): OpsCheckState =>
  checks.reduce<OpsCheckState>(
    (worst, check) =>
      SEVERITY.indexOf(check.state) > SEVERITY.indexOf(worst) ? check.state : worst,
    'ok',
  );

export const opsStatusMessage = (
  heading: string,
  checks: readonly OpsCheck[],
): ReturnType<typeof v2Message> =>
  v2Message([
    new ContainerBuilder()
      .setAccentColor(COLORS[worstOpsState(checks)])
      .addTextDisplayComponents(
        textBlock(
          joinWithinLimit(
            [`## ${heading}`, ...checks.map((check) => `${MARKS[check.state]} ${check.text}`)],
            { maxLength: V2_MAX_TEXT_LENGTH, more: (hidden) => `… +${hidden}` },
          ),
        ),
      ),
  ]);

/**
 * The notice a job scheduler sends when it could not read its stored jobs at
 * startup; `feature` selects the `replies:<feature>.recovery_*` strings.
 */
export const opsRecoveryFailedMessage = (
  t: BoundTranslate,
  feature: 'giveaway' | 'temp_role',
  attempts: number,
): ReturnType<typeof v2Message> =>
  opsStatusMessage(t(`replies:${feature}.recovery_title`), [
    { state: 'failed', text: t('replies:base_bot.recovery_read_failed', { attempts }) },
    { state: 'warning', text: t(`replies:${feature}.recovery_effect`) },
  ]);

/** What startup knows about one guild when the reboot notice is sent. */
export interface RebootState {
  /** `undefined` for a bot without a database. */
  readonly database?:
    | { readonly kind: 'connected' | 'pending' }
    | { readonly kind: 'disabled'; readonly traceId: string };
  /** `undefined` for a bot without a server settings panel. */
  readonly settingsLoaded?: boolean;
  readonly commands: number;
}

/** One line per startup check of the reboot notice. */
export const rebootChecks = (t: BoundTranslate, state: RebootState): OpsCheck[] => [
  ...(state.database === undefined
    ? []
    : [
        state.database.kind === 'disabled'
          ? {
              state: 'failed' as const,
              text: t('replies:base_bot.reboot_database_disabled', {
                traceId: state.database.traceId,
              }),
            }
          : state.database.kind === 'pending'
            ? { state: 'warning' as const, text: t('replies:base_bot.reboot_database_pending') }
            : { state: 'ok' as const, text: t('replies:base_bot.reboot_database_ok') },
      ]),
  ...(state.settingsLoaded === undefined
    ? []
    : [
        state.settingsLoaded
          ? { state: 'ok' as const, text: t('replies:base_bot.reboot_settings_ok') }
          : { state: 'warning' as const, text: t('replies:base_bot.reboot_settings_pending') },
      ]),
  {
    state: 'ok',
    text: t('replies:base_bot.reboot_commands', { count: state.commands }),
  },
];
