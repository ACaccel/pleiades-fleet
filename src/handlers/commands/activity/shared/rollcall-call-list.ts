import type { Guild } from 'discord.js';
import type { BaseBot } from '@bot';

import { visibleActivities } from './visible';
import { createGuildMemberSource } from './rollcall-member-source';
import { rollCallOutcomeReply } from './rollcall-outcome-reply';
import {
  resolveRollCallTargets,
  ROLL_CALL_MAX_TARGETS,
  type RollCallSelection,
} from './rollcall-resolve-targets';

export type CallList =
  | { readonly status: 'ok'; readonly targets: readonly string[]; readonly activityId?: string }
  | {
      readonly status: 'refused';
      readonly key: string;
      readonly params?: Record<string, string | number>;
    };

/** Who a roll call should call: an activity, or chosen members and roles. */
export type CallRequest = { readonly activityId: string } | RollCallSelection;

/**
 * Who a roll call calls: an activity's participants, or the chosen members
 * and the members of the chosen roles. An activity is not consumed; it can
 * be called again. `viewerId` must be able to see the activity.
 */
export const resolveCallList = async (
  bot: BaseBot,
  guild: Guild,
  viewerId: string,
  request: CallRequest,
): Promise<CallList> => {
  if ('activityId' in request) {
    const { activityId } = request;
    const found = bot.getRepos(guild.id)?.activity;
    const result = found ? await found.findByActivityId(activityId) : undefined;
    if (result !== undefined && !result.ok) throw result.error;
    const doc = result?.value;
    if (!doc || visibleActivities(guild, viewerId, [doc]).length === 0) {
      return { status: 'refused', key: 'replies:roll_call.activity_not_found' };
    }
    if (doc.participants.length === 0) {
      return { status: 'refused', key: 'replies:roll_call.no_participants' };
    }
    if (doc.participants.length > ROLL_CALL_MAX_TARGETS) {
      return {
        status: 'refused',
        key: 'replies:roll_call.too_many_targets',
        params: { count: doc.participants.length, max: ROLL_CALL_MAX_TARGETS },
      };
    }
    return { status: 'ok', targets: doc.participants, activityId };
  }

  if (request.userIds.length === 0 && request.roleIds.length === 0)
    return { status: 'refused', key: 'replies:roll_call.missing_target' };
  // Role membership needs every member, not just the gateway cache.
  const source = createGuildMemberSource(guild, await guild.members.fetch());
  const outcome = resolveRollCallTargets(request, source, ROLL_CALL_MAX_TARGETS);
  if (outcome.status !== 'ok') return { status: 'refused', ...rollCallOutcomeReply(outcome) };
  return { status: 'ok', targets: outcome.members.map((member) => member.id) };
};
