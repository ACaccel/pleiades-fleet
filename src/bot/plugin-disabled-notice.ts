/**
 * Tell operators when plugins were disabled during startup. A plugin whose
 * lifecycle hook throws is disabled and the bot keeps running without it, so
 * besides the lifecycle's own error log one summary error is logged and each
 * guild's debug channel gets a notice.
 */
import { withGuildContext, type Translator } from '../core/i18n';
import { logError, type Logger } from '../core/logger';
import type { DisabledPlugin } from '../core/plugin';
import { opsStatusMessage } from '../application/ops/status-notice';
import type { GuildInfo } from './index';

export const notifyDisabledPlugins = async (
  disabled: readonly DisabledPlugin[],
  guilds: Iterable<GuildInfo>,
  translator: Translator | undefined,
  logger: Logger | undefined,
): Promise<void> => {
  if (disabled.length === 0) return;
  logger?.error(
    { plugins: disabled.map(({ id, phase }) => ({ id, phase })) },
    'plugins disabled at startup; the bot runs without them',
  );
  if (translator === undefined) return;
  await Promise.all(
    Array.from(guilds, (slot) =>
      withGuildContext(translator, slot.guild.id, async () => {
        try {
          const channel = slot.channels?.debug;
          if (channel === undefined || !channel.isSendable()) return;
          await channel.send(
            opsStatusMessage(
              translator.t('replies:base_bot.plugins_disabled', { botName: slot.bot_name }),
              disabled.map(({ id, phase }) => ({
                state: 'failed' as const,
                text: translator.t('replies:base_bot.plugin_disabled', { plugin: id, phase }),
              })),
            ),
          );
        } catch (err: unknown) {
          logError(logger, slot.guild.id, err);
        }
      }),
    ),
  );
};
