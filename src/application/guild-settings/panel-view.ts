/**
 * Components V2 rendering of the settings panel: tabs, feature pages, the
 * history view and the modal for one form. Rendering reads only the
 * {@link PanelContext}, so it never waits on the database.
 */
import { ButtonStyle, ContainerBuilder, ModalBuilder } from 'discord.js';
import type { GuildSettingsAudit } from '../../core/guild-settings';
import { EMBED_COLORS } from '../../infra/discord/presentation-colors';
import {
  V2_MAX_COMPONENTS,
  actionButton,
  buttonRow,
  countV2Components,
  divider,
  joinWithinLimit,
  noticeContainer,
  pageControls,
  pageWindow,
  sectionWithButton,
  takeWithinBudget,
  textBlock,
  type NoticeTone,
  type V2TopLevelComponent,
} from '../../infra/discord/v2';
import { roleLabel, canEditPanelPath, type PanelContext } from './panel-context';
import { settingsFieldLabel } from './panel-diff';
import type { SettingsForm } from './panel-forms';
import { panelId } from './panel-id';
import {
  PANEL_ENTRIES,
  PANEL_TABS,
  attentionItems,
  canEnableInPlace,
  entryForms,
  entryState,
  entryVisible,
  opensModal,
  panelEntry,
  visibleTabs,
  type EntryState,
  type PanelEntry,
  type PanelTab,
} from './panel-registry';
import type { GuildSettingsSession, SettingsFormValues } from './session';
import { statusMark, type StatusMark } from '../../infra/discord/status-marks';

export type PanelView =
  | { readonly kind: 'tab'; readonly tab: PanelTab }
  | { readonly kind: 'page'; readonly entry: string; readonly edited?: string }
  | { readonly kind: 'history'; readonly page: number };

/** Serialized view kept on the session so a save can re-render the same place. */
export const encodeView = (view: PanelView): string =>
  view.kind === 'tab'
    ? `tab:${view.tab}`
    : view.kind === 'page'
      ? `page:${view.entry}`
      : `history:${view.page}`;
export const decodeView = (value: string | undefined): PanelView | undefined => {
  const [kind, detail = ''] = (value ?? '').split(':');
  if (kind === 'tab') {
    const tab = PANEL_TABS.find((candidate) => candidate === detail);
    return tab ? { kind, tab } : undefined;
  }
  if (kind === 'page' && panelEntry(detail)) return { kind, entry: detail };
  if (kind === 'history') return { kind, page: Number.parseInt(detail, 10) || 0 };
  return undefined;
};

export interface PanelNotice {
  readonly tone: NoticeTone;
  readonly text: string;
  /** Button beside the notice, such as "Undo" or "Fill in again". */
  readonly action?: { readonly action: string; readonly detail: string; readonly label: string };
}

const MARKS: Readonly<Record<EntryState, StatusMark>> = {
  on: 'ok',
  off: 'off',
  attention: 'warning',
};
const HISTORY_PAGE_SIZE = 8;
const SUMMARY_LIMIT = 300;

/** The entry that owns `formId`. */
export const entryForForm = (formId: string): PanelEntry | undefined =>
  PANEL_ENTRIES.find((entry) => entry.forms.includes(formId));

/** "Auto replies" for a direct modal, "Auto replies · Frequency" for a page group. */
export const formLabel = (form: SettingsForm, ctx: PanelContext): string => {
  const entry = entryForForm(form.id);
  if (!entry) return ctx.t(form.group);
  return opensModal(entry)
    ? ctx.t(entry.label)
    : ctx.t('form_title', { entry: ctx.t(entry.label), group: ctx.t(form.group) });
};

const bounded = (text: string): string =>
  text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT - 1)}…` : text;

const noticeBlock = (session: GuildSettingsSession, notice: PanelNotice): ContainerBuilder =>
  noticeContainer(
    notice.tone,
    notice.text,
    notice.action &&
      actionButton(
        panelId(session.id, notice.action.action, notice.action.detail),
        notice.action.label,
        notice.action.action === 'retry' ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
  );

const editorsLine = (ctx: PanelContext): string => {
  const access = ctx.committed.access;
  if (access.mode === 'everyone') return ctx.t('editors.everyone');
  if (access.mode === 'managers') return ctx.t('editors.managers');
  const roles = access.roleIds.map((id) => roleLabel(ctx, id));
  return ctx.t('editors.roles', {
    roles:
      roles.length > 3
        ? ctx.t('more_items', { count: roles.length })
        : roles.join(ctx.t('summary.list_separator')),
  });
};

/** A needs-attention fix opens the entry's repair form directly when the editor may use it. */
const fixTarget = (session: GuildSettingsSession, entry: PanelEntry, ctx: PanelContext): string =>
  entry.fixForm && entryForms(entry, ctx).some((form) => form.id === entry.fixForm)
    ? panelId(session.id, 'edit', entry.fixForm)
    : panelId(session.id, 'fix', entry.id);

const entryButton = (
  session: GuildSettingsSession,
  entry: PanelEntry,
  state: EntryState | undefined,
  ctx: PanelContext,
) => {
  if (entry.view) return actionButton(panelId(session.id, 'open', entry.id), ctx.t('button.view'));
  if (state === 'off' && entry.feature && canEnableInPlace(entry, ctx))
    return actionButton(
      panelId(session.id, 'on', entry.feature),
      ctx.t('button.enable'),
      ButtonStyle.Success,
    );
  return actionButton(
    panelId(session.id, 'open', entry.id),
    ctx.t('button.settings'),
    state === 'attention' ? ButtonStyle.Primary : ButtonStyle.Secondary,
  );
};

const tabRow = (session: GuildSettingsSession, ctx: PanelContext, active: PanelTab) =>
  buttonRow(
    ...visibleTabs(ctx).map((tab) =>
      actionButton(
        panelId(session.id, 'tab', tab),
        ctx.t(`tab.${tab}`),
        tab === active ? ButtonStyle.Primary : ButtonStyle.Secondary,
      ),
    ),
  );

const renderTab = (
  session: GuildSettingsSession,
  ctx: PanelContext,
  tab: PanelTab,
  head: V2TopLevelComponent[],
): V2TopLevelComponent[] => {
  const tabs = visibleTabs(ctx);
  const active = tabs.includes(tab) ? tab : (tabs[0] ?? 'server');
  const main = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(textBlock(`## ${ctx.t('title')}`, `-# ${editorsLine(ctx)}`))
    .addActionRowComponents(tabRow(session, ctx, active))
    .addSeparatorComponents(divider());
  for (const entry of PANEL_ENTRIES) {
    if (entry.tab !== active || !entryVisible(entry, ctx)) continue;
    const state = entryState(entry, ctx.committed, ctx);
    const mark = state ? `${statusMark(MARKS[state])} ` : '';
    const summary = bounded(entry.summary(ctx.committed, ctx));
    main.addSectionComponents(
      sectionWithButton(
        `${mark}**${ctx.t(entry.label)}**${summary ? `\n-# ${summary}` : ''}`,
        entryButton(session, entry, state, ctx),
      ),
    );
  }
  if (active === 'server')
    main.addTextDisplayComponents(textBlock(`-# ${ctx.t('storage_notice')}`));
  const problems = attentionItems(ctx.committed, ctx);
  if (problems.length === 0) return [...head, main];
  // One container plus one overflow line beyond the sections that fit.
  const budget = V2_MAX_COMPONENTS - countV2Components([...head, main]) - 2;
  const { shown, hidden } = takeWithinBudget(problems, budget, () => 3);
  const attention = new ContainerBuilder().setAccentColor(EMBED_COLORS.warning);
  for (const { entry, reason } of shown)
    attention.addSectionComponents(
      sectionWithButton(
        `${MARKS.attention} ${ctx.t('attention.line', { label: ctx.t(entry.label), reason })}`,
        actionButton(fixTarget(session, entry, ctx), ctx.t('button.fix'), ButtonStyle.Primary),
      ),
    );
  if (hidden > 0)
    attention.addTextDisplayComponents(
      textBlock(`-# ${ctx.t('attention.more', { count: hidden })}`),
    );
  return shown.length > 0 || hidden > 0 ? [...head, attention, main] : [...head, main];
};

const backRow = (session: GuildSettingsSession, ctx: PanelContext, tab: PanelTab) =>
  buttonRow(
    actionButton(
      panelId(session.id, 'back', tab),
      ctx.t('button.back', { tab: ctx.t(`tab.${tab}`) }),
    ),
  );

const renderPage = (
  session: GuildSettingsSession,
  ctx: PanelContext,
  entry: PanelEntry,
  edited: string | undefined,
  head: V2TopLevelComponent[],
): V2TopLevelComponent[] => {
  const page = new ContainerBuilder()
    .setAccentColor(EMBED_COLORS.info)
    .addTextDisplayComponents(
      textBlock(
        `## ${ctx.t(entry.label)}`,
        `-# ${ctx.t('page_path', { tab: ctx.t(`tab.${entry.tab}`), entry: ctx.t(entry.label) })}`,
      ),
    )
    .addSeparatorComponents(divider());
  for (const form of entryForms(entry, ctx))
    page.addSectionComponents(
      sectionWithButton(
        `**${ctx.t(form.group)}**${edited === form.id ? ` ${ctx.t('just_edited')}` : ''}\n${bounded(form.summary(ctx.committed, ctx))}`,
        actionButton(panelId(session.id, 'edit', form.id), ctx.t('button.modify')),
      ),
    );
  const notes = entry.notes?.(ctx) ?? [];
  if (notes.length > 0)
    page.addTextDisplayComponents(textBlock(...notes.map((note) => `-# ${note}`)));
  page.addSeparatorComponents(divider()).addActionRowComponents(backRow(session, ctx, entry.tab));
  return [...head, page];
};

const renderHistory = (
  session: GuildSettingsSession,
  ctx: PanelContext,
  audit: readonly GuildSettingsAudit[],
  requested: number,
  head: V2TopLevelComponent[],
): V2TopLevelComponent[] => {
  const entries = audit
    .map((entry) => ({
      ...entry,
      paths: entry.paths.filter((path) => canEditPanelPath(ctx.actor, ctx.committed, path)),
    }))
    .filter((entry) => entry.paths.length > 0)
    .reverse();
  const window = pageWindow(entries, requested, HISTORY_PAGE_SIZE);
  const lines = window.items.map((entry) =>
    ctx.t('history_entry', {
      revision: entry.revision,
      actor: entry.userId,
      time: Math.floor(entry.at / 1000),
      fields: joinWithinLimit(
        entry.paths.map((path) => settingsFieldLabel(path, ctx.t)),
        {
          maxLength: 200,
          separator: ctx.t('summary.list_separator'),
          more: (count) => ctx.t('more_items', { count }),
        },
      ),
    }),
  );
  const view = new ContainerBuilder().setAccentColor(EMBED_COLORS.info).addTextDisplayComponents(
    textBlock(
      `## ${ctx.t('entry.history')}`,
      lines.length > 0
        ? joinWithinLimit(lines, {
            maxLength: 3000,
            more: (count) => ctx.t('more_items', { count }),
          })
        : ctx.t('empty_history'),
    ),
  );
  const controls = pageControls({
    page: window.page,
    pageCount: window.pageCount,
    customId: (target) => panelId(session.id, 'history', String(target)),
  });
  if (controls) view.addActionRowComponents(controls);
  view.addSeparatorComponents(divider()).addActionRowComponents(backRow(session, ctx, 'server'));
  return [...head, view];
};

/**
 * The panel message for `view`, with an optional notice on top. Unknown or
 * hidden pages fall back to the first tab.
 */
export const renderPanel = (
  session: GuildSettingsSession,
  ctx: PanelContext,
  view: PanelView,
  notice?: PanelNotice,
  audit: readonly GuildSettingsAudit[] = [],
): V2TopLevelComponent[] => {
  const head = notice ? [noticeBlock(session, notice)] : [];
  if (view.kind === 'history') return renderHistory(session, ctx, audit, view.page, head);
  if (view.kind === 'page') {
    const entry = panelEntry(view.entry);
    if (entry && entryVisible(entry, ctx) && !opensModal(entry) && !entry.view)
      return renderPage(session, ctx, entry, view.edited, head);
    return renderTab(session, ctx, entry?.tab ?? 'chat', head);
  }
  return renderTab(session, ctx, view.tab, head);
};

/** The modal for `form`, filled with `values` (current settings or a rejected submission). */
export const buildFormModal = (
  session: GuildSettingsSession,
  form: SettingsForm,
  nonce: string,
  values: SettingsFormValues,
  ctx: PanelContext,
): ModalBuilder =>
  new ModalBuilder()
    .setCustomId(panelId(session.id, 'modal', form.id, nonce))
    .setTitle(formLabel(form, ctx).slice(0, 45))
    .setLabelComponents(...form.fields(values, ctx).slice(0, 5));
