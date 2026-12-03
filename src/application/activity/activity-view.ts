/**
 * The announcement message of an activity: a Components V2 card showing
 * its state and participant list, with each button beside the part it
 * acts on. Mentions render without pinging; the payload helpers set
 * `allowedMentions: { parse: [] }`.
 */
import { ButtonStyle, ContainerBuilder, time, TimestampStyles } from 'discord.js';

import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import {
  V2_MAX_TEXT_LENGTH,
  actionButton,
  buttonRow,
  divider,
  joinWithinLimit,
  sectionWithButton,
  textBlock,
  v2TextLength,
  type V2TopLevelComponent,
} from '../../infra/discord/v2';
import type { BoundTranslate } from '../../core/i18n';
import { encodeId } from '../../infra/discord/custom-id';

/** Button custom IDs; `buttons/activity` routes on the second segment. */
const ACTIVITY_BUTTON = {
  join: encodeId('activity', 'join'),
  leave: encodeId('activity', 'leave'),
  rollCall: encodeId('activity', 'rollcall'),
  close: encodeId('activity', 'close'),
} as const;

const K = 'replies:activity';

/** The stored fields the announcement shows; a lean `ActivityDoc` satisfies it. */
export interface ActivityView {
  readonly title: string;
  readonly description?: string | null;
  readonly creator_id?: string | null;
  readonly role_id?: string | null;
  readonly capacity?: number | null;
  readonly starts_at?: number | null;
  readonly expired_at: number;
  readonly status?: string | null;
  readonly participants: readonly string[];
  readonly attendance?: readonly { readonly present: readonly string[]; readonly total: number }[];
}

type ActivityStatus = 'open' | 'closed' | 'cancelled';

const statusOf = (view: ActivityView): ActivityStatus =>
  view.status === 'closed' || view.status === 'cancelled' ? view.status : 'open';

const unix = (at: number): number => Math.floor(at / 1000);

/** Start, deadline, role and organizer lines. */
const detailLines = (view: ActivityView, status: ActivityStatus, t: BoundTranslate): string[] => {
  const lines: string[] = [];
  if (typeof view.starts_at === 'number') {
    lines.push(
      t(`${K}.line_start`, { time: time(unix(view.starts_at), TimestampStyles.FullDateShortTime) }),
    );
  }
  lines.push(
    status === 'open'
      ? t(`${K}.line_deadline`, {
          time: `${time(unix(view.expired_at), TimestampStyles.LongDateShortTime)} (${time(unix(view.expired_at), TimestampStyles.RelativeTime)})`,
        })
      : t(`${K}.line_deadline`, { time: t(`${K}.deadline_passed`) }),
  );
  if (view.role_id) lines.push(t(`${K}.line_role`, { role: `<@&${view.role_id}>` }));
  if (view.creator_id) lines.push(t(`${K}.line_creator`, { creator: `<@${view.creator_id}>` }));
  return lines;
};

const countLabel = (view: ActivityView): string =>
  typeof view.capacity === 'number'
    ? `${String(view.participants.length)} / ${String(view.capacity)}`
    : String(view.participants.length);

/** The card with `participants` as the participant list text. */
const buildCard = (
  view: ActivityView,
  status: ActivityStatus,
  participants: string,
  t: BoundTranslate,
): ContainerBuilder => {
  const card = new ContainerBuilder().setAccentColor(
    status === 'open' ? EMBED_COLORS.celebration : EMBED_COLORS.neutral,
  );
  const heading = `## ${t(`${K}.title_${status}`, { title: view.title })}`;
  card.addTextDisplayComponents(
    view.description ? textBlock(heading, view.description) : textBlock(heading),
  );

  const details = detailLines(view, status, t).join('\n');
  if (status === 'open') {
    card.addSectionComponents(
      sectionWithButton(
        details,
        actionButton(ACTIVITY_BUTTON.close, t(`${K}.button_close`), ButtonStyle.Danger),
      ),
    );
  } else {
    card.addTextDisplayComponents(textBlock(details));
  }

  card
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(
      textBlock(t(`${K}.line_participants`, { count: countLabel(view) }), participants),
    );
  if (status === 'open') {
    card.addActionRowComponents(
      buttonRow(
        actionButton(ACTIVITY_BUTTON.join, t(`${K}.button_join`), ButtonStyle.Success),
        actionButton(ACTIVITY_BUTTON.leave, t(`${K}.button_leave`)),
      ),
    );
  }

  const latest = view.attendance?.at(-1);
  const attendance =
    latest === undefined
      ? t(`${K}.line_no_attendance`)
      : t(`${K}.line_attendance`, {
          present: latest.present.length,
          total: latest.total,
        });
  card.addSeparatorComponents(divider());
  if (status === 'cancelled') {
    card.addTextDisplayComponents(textBlock(attendance));
  } else {
    card.addSectionComponents(
      sectionWithButton(
        attendance,
        actionButton(ACTIVITY_BUTTON.rollCall, t(`${K}.button_roll_call`), ButtonStyle.Primary),
      ),
    );
  }
  return card.addTextDisplayComponents(textBlock(`-# ${t(`${K}.footer_${status}`)}`));
};

/**
 * The announcement for `view` in its current state. The participant list
 * takes whatever is left of the 4000-character budget and ends with an
 * "N more" line when it does not fit.
 */
export const renderActivity = (view: ActivityView, t: BoundTranslate): V2TopLevelComponent[] => {
  const status = statusOf(view);
  if (view.participants.length === 0) {
    return [buildCard(view, status, t(`${K}.none`), t)];
  }
  const budget = V2_MAX_TEXT_LENGTH - v2TextLength([buildCard(view, status, '', t)]);
  const list = joinWithinLimit(
    view.participants.map((id) => `<@${id}>`),
    {
      maxLength: budget,
      separator: ' ',
      more: (count) => t(`${K}.and_more`, { count }),
    },
  );
  return [buildCard(view, status, list, t)];
};
