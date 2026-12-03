/**
 * The Components V2 layout shared by `/thread voteban` and `/vote timeout`
 * cards: heading and rule (or result), the vote's facts, the tally, and
 * the ballot buttons inside the container.
 */
import {
  ContainerBuilder,
  time,
  TimestampStyles,
  type ButtonBuilder,
  type TimestampStylesString,
} from 'discord.js';

import { buttonRow, divider, textBlock } from '../../infra/discord/v2';

interface VoteCardInput {
  readonly accent: number;
  readonly title: string;
  /** The rule while open; the result and its reason once closed. */
  readonly status: string;
  /** Label/value pairs, one line each. */
  readonly facts: readonly (readonly [string, string])[];
  /** The tally line, already labelled. */
  readonly tally: string;
  /** Ballot buttons; omitted when the card is only a record of the result. */
  readonly buttons?: readonly ButtonBuilder[];
  /** Subtext under the buttons, such as the bot's call to vote. */
  readonly footer?: string;
}

/** One fact line: a bold label and its value. */
const fact = ([label, value]: readonly [string, string]): string => `**${label}** ${value}`;

/** An absolute short time with its relative form, for deadlines and end times. */
export const timeWithRelative = (
  at: number,
  style: TimestampStylesString = TimestampStyles.ShortTime,
): string => {
  const date = new Date(at);
  return `${time(date, style)} (${time(date, TimestampStyles.RelativeTime)})`;
};

export const buildVoteCard = ({
  accent,
  title,
  status,
  facts,
  tally,
  buttons,
  footer,
}: VoteCardInput): ContainerBuilder => {
  const card = new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents(textBlock(`### ${title}`, status))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(...facts.map(fact)))
    .addSeparatorComponents(divider())
    .addTextDisplayComponents(textBlock(tally));
  if (buttons && buttons.length > 0) card.addActionRowComponents(buttonRow(...buttons));
  if (footer) card.addTextDisplayComponents(textBlock(`-# ${footer}`));
  return card;
};
