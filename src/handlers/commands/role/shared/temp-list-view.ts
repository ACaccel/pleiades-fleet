/**
 * The private `/role temp list` view: one Components V2 container with a
 * page of active temporary roles, soonest expiry first, paged in place by
 * the `temp_role_list` buttons. Role names are member-chosen, so the view
 * shows mentions only; nothing in it pings.
 */
import { ContainerBuilder, time, TimestampStyles } from 'discord.js';

import type { BoundTranslate } from '../../../../core/i18n';
import { decodeId, encodeId } from '../../../../infra/discord/custom-id';
import { EMBED_COLORS } from '../../../../infra/discord/presentation-colors';
import { pageControls, pageWindow, textBlock, v2Edit } from '../../../../infra/discord/v2';
import type { TempRoleDoc } from '../../../../persistence/schemas/temp-role.schema';

const TEMP_ROLE_LIST = 'temp_role_list';
/** Each line is under 120 characters, so a page stays far below the text limit. */
const PAGE_SIZE = 20;

/** `temp_role_list|<page>`, zero-based; the disabled counter carries `-1`. */
const encodeTempListId = (page: number): string => encodeId(TEMP_ROLE_LIST, page);

/** The requested page, or `undefined` for a malformed ID. */
export const decodeTempListId = (customId: string): number | undefined => {
  const [page] = decodeId(customId, TEMP_ROLE_LIST, 1) ?? [];
  return page !== undefined && /^\d{1,4}$/u.test(page) ? Number(page) : undefined;
};

/** One page of `roles`, clamped into range, as an edit body. */
export const buildTempRoleList = (
  t: BoundTranslate,
  roles: readonly TempRoleDoc[],
  requestedPage: number,
): ReturnType<typeof v2Edit> => {
  const sorted = [...roles].sort((a, b) => a.expires_at - b.expires_at);
  const window = pageWindow(sorted, requestedPage, PAGE_SIZE);
  const container = new ContainerBuilder().setAccentColor(EMBED_COLORS.info);
  if (sorted.length === 0) {
    container.addTextDisplayComponents(textBlock(t('replies:temp_role.list_empty')));
    return v2Edit([container]);
  }
  container.addTextDisplayComponents(
    textBlock(
      `### ${t('replies:temp_role.list_header', { count: sorted.length })}`,
      ...window.items.map((doc) =>
        t('replies:temp_role.list_line', {
          role: `<@&${doc.role_id}>`,
          creator: `<@${doc.creator_id}>`,
          expiry: time(Math.floor(doc.expires_at / 1000), TimestampStyles.RelativeTime),
        }),
      ),
    ),
  );
  const controls = pageControls({
    page: window.page,
    pageCount: window.pageCount,
    customId: encodeTempListId,
  });
  if (controls !== undefined) container.addActionRowComponents(controls);
  return v2Edit([container]);
};
