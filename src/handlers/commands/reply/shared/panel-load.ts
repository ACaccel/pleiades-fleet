/**
 * Reads one page of the `/reply list` panel from the guild's entries.
 * Every render re-reads the store, so a page reflects changes made since
 * the panel opened, and a page past the end lands on the last one.
 */
import { pageBounds } from '../../../../infra/discord/v2';
import type { ReplyFilter, ReplyRepo } from '../../../../persistence/repositories/reply.repo';
import type { Result } from '@core/result';
import type { DatabaseError } from '../../../../core/errors';
import { decodeFilter, encodeFilter, isKeywordFilter, type EncodedFilter } from './panel-state';
import { REPLY_PANEL_PAGE_SIZE, type PanelModel, type PanelNotice } from './panel-view';

export interface PanelRequest {
  /** A filter chosen by the command, or one carried by a button. */
  readonly filter: ReplyFilter | EncodedFilter;
  readonly page: number;
  readonly canDelete: PanelModel['canDelete'];
  readonly confirming?: string;
  readonly notice?: PanelNotice;
}

/** The value of a repository read; its `DatabaseError` reaches the caller's boundary. */
const valueOf = <T>(result: Result<T, DatabaseError>): T => {
  if (!result.ok) throw result.error;
  return result.value;
};

/** A filter that nothing matches, for a keyword whose entries are all gone. */
const NOTHING: ReplyFilter = { type: 'keyword', input: '' };

/**
 * The model for one page. Throws the repository's `DatabaseError`, which
 * the caller's `replyForError` boundary reports.
 */
export const loadReplyPanel = async (
  repo: ReplyRepo,
  request: PanelRequest,
): Promise<PanelModel> => {
  let filter: ReplyFilter;
  let encodedFilter: EncodedFilter;
  let notice = request.notice;
  if (typeof request.filter === 'string') {
    encodedFilter = request.filter;
    const keywords = isKeywordFilter(request.filter) ? valueOf(await repo.listKeywords()) : [];
    const decoded = decodeFilter(request.filter, keywords);
    filter = decoded === 'gone' ? NOTHING : decoded;
    if (decoded === 'gone') notice ??= 'filter_gone';
  } else {
    filter = request.filter;
    encodedFilter = encodeFilter(filter);
  }
  const read = (page: number) =>
    repo.listPage(filter, page * REPLY_PANEL_PAGE_SIZE, REPLY_PANEL_PAGE_SIZE);
  let result = valueOf(await read(Math.max(0, request.page)));
  let { page, pageCount } = pageBounds(result.total, request.page, REPLY_PANEL_PAGE_SIZE);
  if (page !== request.page && result.total > 0) {
    // The list shrank below the requested page: show its last page instead.
    result = valueOf(await read(page));
    ({ page, pageCount } = pageBounds(result.total, page, REPLY_PANEL_PAGE_SIZE));
  }
  return {
    filter,
    encodedFilter,
    page,
    pageCount,
    total: result.total,
    items: result.items,
    canDelete: request.canDelete,
    ...(request.confirming === undefined ? {} : { confirming: request.confirming }),
    ...(notice === undefined ? {} : { notice }),
  };
};
