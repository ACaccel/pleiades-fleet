/**
 * The `/ai whitelist list` panel: one section per member with **Remove**
 * beside it, a confirmation in place and paging that edits the same message.
 */
import { ButtonStyle, ContainerBuilder } from 'discord.js';

import type { BoundTranslate } from '../../../../core/i18n';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import {
  actionButton,
  divider,
  pageControls,
  pageWindow,
  sectionWithButton,
  textBlock,
  v2Edit,
} from '../../../../infra/discord/v2';

/** Ten rows of three components each keep a page under the 40-component limit. */
const AI_WHITELIST_PAGE_SIZE = 10;

/** One whitelisted member as the panel shows it. */
export interface AiWhitelistEntry {
  readonly userId: string;
  readonly provider: string;
  readonly model: string;
}

/** A press on the panel; pages are zero-based. */
export type AiWhitelistAction =
  | { readonly kind: 'page'; readonly page: number }
  | { readonly kind: 'remove' | 'confirm'; readonly userId: string; readonly page: number };

const AI_WHITELIST_BUTTON_ID = 'ai_whitelist';

export const encodeAiWhitelistCustomId = (action: AiWhitelistAction): string =>
  action.kind === 'page'
    ? `${AI_WHITELIST_BUTTON_ID}|page|${action.page}`
    : `${AI_WHITELIST_BUTTON_ID}|${action.kind}|${action.userId}|${action.page}`;

const PAGE_ID = /^ai_whitelist\|page\|(\d{1,4})$/u;
const ENTRY_ID = /^ai_whitelist\|(remove|confirm)\|(\d{1,20})\|(\d{1,4})$/u;

/** `undefined` for an ID this version does not issue, such as the disabled page counter. */
export const decodeAiWhitelistCustomId = (customId: string): AiWhitelistAction | undefined => {
  const page = PAGE_ID.exec(customId);
  if (page !== null) return { kind: 'page', page: Number(page[1]) };
  const entry = ENTRY_ID.exec(customId);
  if (entry === null) return undefined;
  return {
    kind: entry[1] === 'confirm' ? 'confirm' : 'remove',
    userId: entry[2] ?? '',
    page: Number(entry[3]),
  };
};

/**
 * One page of the whitelist. `confirming` turns that member's **Remove** into
 * **Confirm removal**; `notice` reports the last change above the list.
 */
export const aiWhitelistPanel = (
  t: BoundTranslate,
  entries: readonly AiWhitelistEntry[],
  page: number,
  options: { readonly confirming?: string; readonly notice?: string } = {},
): ReturnType<typeof v2Edit> => {
  const window = pageWindow(entries, page, AI_WHITELIST_PAGE_SIZE);
  const container = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(
        `## ${t('replies:ai_whitelist.title', { count: entries.length })}`,
        ...(options.notice === undefined ? [] : [`-# ${options.notice}`]),
      ),
    )
    .addSeparatorComponents(divider());
  if (entries.length === 0)
    container.addTextDisplayComponents(textBlock(t('replies:ai_whitelist.empty')));
  for (const entry of window.items) {
    const line = `<@${entry.userId}> — \`${entry.provider}\` / \`${entry.model}\``;
    const confirming = options.confirming === entry.userId;
    container.addSectionComponents(
      sectionWithButton(
        confirming ? [line, `-# ${t('replies:ai_whitelist.confirm_hint')}`] : line,
        actionButton(
          encodeAiWhitelistCustomId({
            kind: confirming ? 'confirm' : 'remove',
            userId: entry.userId,
            page: window.page,
          }),
          t(confirming ? 'replies:ai_whitelist.confirm_remove' : 'replies:ai_whitelist.remove'),
          ButtonStyle.Danger,
        ),
      ),
    );
  }
  const controls = pageControls({
    page: window.page,
    pageCount: window.pageCount,
    customId: (target) =>
      target < 0
        ? `${AI_WHITELIST_BUTTON_ID}|page|-`
        : encodeAiWhitelistCustomId({ kind: 'page', page: target }),
  });
  if (controls !== undefined) container.addActionRowComponents(controls);
  return v2Edit([container]);
};
