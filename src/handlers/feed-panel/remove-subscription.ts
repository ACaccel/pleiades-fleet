/**
 * Removing one subscription from the `/feed list` panel.
 *
 * Authority is ungated, reach is not, as in `/feed unsubscribe`: the
 * member must still see the destination channel. The delete addresses the
 * channel, platform and account the list showed, so it cannot reach a
 * different subscription than the one on the button.
 */
import type { BaseBot } from '@bot';
import { bindTranslator } from '../../core/i18n';
import { logSystem, ops } from '../../core/logger';
import { gateFeedChannel } from '../feed-channel-gate';
import { formatRemovedForLog } from '../feed-removed-list';
import { formatFeedTarget } from '../feed-target-label';
import { requireGuildRepos } from '../require-guild-repos';
import { FeedPanelError, type FeedListDraft } from './session';
import { FeedPanelNotice, type PanelInteraction } from './context';

/** @returns whether the panel should re-render (`false` once the repos replied). */
export const removeListedSubscription = async (
  interaction: PanelInteraction,
  bot: BaseBot,
  draft: FeedListDraft,
  targetId: string,
): Promise<boolean> => {
  const target = draft.targets.find((candidate) => candidate.id === targetId);
  if (!target || !interaction.guild) throw new FeedPanelError('expired');
  const gate = gateFeedChannel(interaction.guild, target.channelId, interaction.user.id);
  if (gate.kind === 'refused') throw new FeedPanelNotice(gate.key, gate.params);
  const repos = await requireGuildRepos(bot, interaction);
  if (!repos) return false;
  const deleted = await repos.feedSubscription.deleteWhere({
    channelId: target.channelId,
    platform: target.platform,
    accounts: [target.account],
  });
  if (!deleted.ok) throw deleted.error;
  // Gone either way: someone else may have removed it since the list was drawn.
  draft.targets = draft.targets.filter((candidate) => candidate.id !== targetId);
  const t = bindTranslator(bot.translator);
  const label = `${target.platform} ${formatFeedTarget(target.platform, target.account, t)}`;
  if (deleted.value.length > 0)
    logSystem(
      bot.logger,
      ops.feed.subscriptionsRemoved(
        target.channelId,
        deleted.value.length,
        formatRemovedForLog(deleted.value),
      ),
    );
  draft.notice = t(
    deleted.value.length > 0 ? 'replies:feed.panel.removed' : 'replies:feed.panel.remove_missing',
    { target: label.replace(/`/g, ' ') },
  );
  return true;
};
