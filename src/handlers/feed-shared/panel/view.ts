import type { BoundTranslate } from '../../../core/i18n';
import { noticeContainer, v2Edit } from '../../../infra/discord/v2';
import { renderFeedEditor } from './editor-view';
import { renderFeedList } from './list-view';
import type { FeedPanelSession } from './session';

export { buildFeedKeywordModal } from './keyword-modal';

/** The panel's current view as a V2 edit, so it also converts a legacy message in place. */
export const renderFeedPanel = (
  session: FeedPanelSession,
  t: BoundTranslate,
): ReturnType<typeof v2Edit> =>
  v2Edit(
    session.draft.kind === 'list'
      ? renderFeedList(session, session.draft, t)
      : renderFeedEditor(session, session.draft, t),
  );

/** The panel after it is closed: a notice in place of the draft, with no buttons. */
export const renderFeedPanelNotice = (text: string): ReturnType<typeof v2Edit> =>
  v2Edit([noticeContainer('info', text)]);
