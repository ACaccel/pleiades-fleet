import type { ModalSubmitInteraction } from 'discord.js';
import { normalizeTitle } from '../../application/announcement/render';
import type { AnnouncementAccent } from '../../persistence/repositories/announcement.repo';
import {
  ANNOUNCEMENT_ACCENTS,
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_TITLE_MAX,
} from '../../persistence/schemas/announcement.schema';
import { AnnounceNotice } from './session';

export type ModalFields = Pick<
  ModalSubmitInteraction['fields'],
  'getTextInputValue' | 'getField' | 'getStringSelectValues'
>;

const SNOWFLAKE = /^\d{17,20}$/;

/** IDs chosen in a channel or role select; at most one here. */
const selectedId = (fields: ModalFields, id: string): string | null => {
  const field = fields.getField(id);
  const values =
    'values' in field && Array.isArray(field.values) ? (field.values as unknown[]) : [];
  if (
    values.length > 1 ||
    values.some((value) => typeof value !== 'string' || !SNOWFLAKE.test(value))
  )
    throw new AnnounceNotice('replies:announce.invalid');
  return (values[0] as string | undefined) ?? null;
};

export interface ContentInput {
  readonly channelId?: string | null;
  readonly roleId?: string | null;
  readonly title: string | null;
  readonly body: string;
}

/** Title and body, plus channel and role when the form offered them. */
export const readContent = (fields: ModalFields, targets: boolean): ContentInput => ({
  ...(targets
    ? { channelId: selectedId(fields, 'channel'), roleId: selectedId(fields, 'role') }
    : {}),
  title: normalizeTitle(fields.getTextInputValue('title')),
  body: fields.getTextInputValue('body').trim(),
});

/** The first content rule `input` breaks, as a `replies:announce.problem` key suffix. */
export const contentProblem = (input: Pick<ContentInput, 'title' | 'body'>): string | undefined => {
  if (input.body === '') return 'body_empty';
  if (input.body.length > ANNOUNCEMENT_BODY_MAX) return 'body_too_long';
  if ((input.title?.length ?? 0) > ANNOUNCEMENT_TITLE_MAX) return 'title_too_long';
  return undefined;
};

export const readMoreOptions = (
  fields: ModalFields,
): { readonly accent: AnnouncementAccent; readonly showAuthor: boolean } => {
  const [accent] = fields.getStringSelectValues('accent');
  const [author] = fields.getStringSelectValues('show_author');
  const chosen = ANNOUNCEMENT_ACCENTS.find((candidate) => candidate === accent);
  if (!chosen || (author !== 'on' && author !== 'off'))
    throw new AnnounceNotice('replies:announce.invalid');
  return { accent: chosen, showAuthor: author === 'on' };
};
