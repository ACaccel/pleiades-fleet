// AUTO-GENERATED — do not edit. Source: scripts/gen-registry.ts
// Run `npm run handlers:gen` after adding, renaming, or removing a handler
// subdirectory; CI verifies this file matches the on-disk layout via
// `npm run handlers:gen:check`.

import type { ButtonHandler } from '.';
import { default as Handler_0 } from './activity';
import { default as Handler_1 } from './announce';
import { default as Handler_2 } from './archive';
import { default as Handler_3 } from './bug_ticket';
import { default as Handler_4 } from './db_page';
import { default as Handler_5 } from './db_view';
import { default as Handler_6 } from './feed_clear_cancel';
import { default as Handler_7 } from './feed_clear_confirm';
import { default as Handler_8 } from './feed_panel';
import { default as Handler_9 } from './gallery_page';
import { default as Handler_10 } from './giveaway';
import { default as Handler_11 } from './help_page';
import { default as Handler_12 } from './level_page';
import { default as Handler_13 } from './roll_call';
import { default as Handler_14 } from './settings';
import { default as Handler_15 } from './thread_claim';
import { default as Handler_16 } from './thread_list';
import { default as Handler_17 } from './thread_vote';
import { default as Handler_18 } from './toggle_role';
export const BUTTON_REGISTRY = {
  activity: Handler_0,
  announce: Handler_1,
  archive: Handler_2,
  bug_ticket: Handler_3,
  db_page: Handler_4,
  db_view: Handler_5,
  feed_clear_cancel: Handler_6,
  feed_clear_confirm: Handler_7,
  feed_panel: Handler_8,
  gallery_page: Handler_9,
  giveaway: Handler_10,
  help_page: Handler_11,
  level_page: Handler_12,
  roll_call: Handler_13,
  settings: Handler_14,
  thread_claim: Handler_15,
  thread_list: Handler_16,
  thread_vote: Handler_17,
  toggle_role: Handler_18,
} as const satisfies Readonly<Record<string, new () => ButtonHandler>>;
