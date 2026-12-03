// AUTO-GENERATED — do not edit. Source: scripts/gen-registry.ts
// Run `npm run handlers:gen` after adding, renaming, or removing a handler
// subdirectory; CI verifies this file matches the on-disk layout via
// `npm run handlers:gen:check`.

import type { ButtonHandler } from '.';
import { default as Handler_0 } from './activity';
import { default as Handler_1 } from './ai_prompt';
import { default as Handler_2 } from './ai_whitelist';
import { default as Handler_3 } from './announce';
import { default as Handler_4 } from './archive';
import { default as Handler_5 } from './ban_vote';
import { default as Handler_6 } from './bug_ticket';
import { default as Handler_7 } from './db_page';
import { default as Handler_8 } from './db_view';
import { default as Handler_9 } from './feed_clear';
import { default as Handler_10 } from './feed_panel';
import { default as Handler_11 } from './gallery_page';
import { default as Handler_12 } from './giveaway';
import { default as Handler_13 } from './help_page';
import { default as Handler_14 } from './level_page';
import { default as Handler_15 } from './reply_panel';
import { default as Handler_16 } from './roll_call';
import { default as Handler_17 } from './settings';
import { default as Handler_18 } from './temp_role_list';
import { default as Handler_19 } from './thread_claim';
import { default as Handler_20 } from './thread_list';
import { default as Handler_21 } from './thread_managers';
import { default as Handler_22 } from './thread_vote';
import { default as Handler_23 } from './toggle_role';
export const BUTTON_REGISTRY = {
  activity: Handler_0,
  ai_prompt: Handler_1,
  ai_whitelist: Handler_2,
  announce: Handler_3,
  archive: Handler_4,
  ban_vote: Handler_5,
  bug_ticket: Handler_6,
  db_page: Handler_7,
  db_view: Handler_8,
  feed_clear: Handler_9,
  feed_panel: Handler_10,
  gallery_page: Handler_11,
  giveaway: Handler_12,
  help_page: Handler_13,
  level_page: Handler_14,
  reply_panel: Handler_15,
  roll_call: Handler_16,
  settings: Handler_17,
  temp_role_list: Handler_18,
  thread_claim: Handler_19,
  thread_list: Handler_20,
  thread_managers: Handler_21,
  thread_vote: Handler_22,
  toggle_role: Handler_23,
} as const satisfies Readonly<Record<string, new () => ButtonHandler>>;
