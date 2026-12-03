/**
 * `/settings` controller: opens the panel, navigates it in place and saves
 * each submitted form immediately.
 *
 * Navigation and modal opening answer from memory (the cached snapshot and
 * the session), so they never wait on the database before `update` or
 * `showModal`. Saving acknowledges first, then re-reads membership and
 * settings and goes through the service's revision, authority and audit
 * checks.
 */
import { randomBytes } from 'node:crypto';
import {
  ChannelType,
  GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  escapeMarkdown,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChannelSelectMenuInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type RoleSelectMenuInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import {
  cloneSettings,
  GuildSettingsError,
  type GuildSettings,
  type GuildSettingsActor,
  type GuildSettingsSnapshot,
} from '../../core/guild-settings';
import type { Translator } from '../../core/i18n';
import { logError, type Logger } from '../../core/logger';
import { getOptionalString } from '../../infra/discord/options';
import {
  GUILD_IMAGE_MAX_BYTES,
  GuildImageError,
  type GuildImageStore,
} from '../../infra/guild-images/store';
import { replyForError } from '../../infra/discord/reply-for-error';
import { isUnknownMemberError } from '../../infra/discord/unknown-member';
import { sendFailureText, v2Edit } from '../../infra/discord/v2';
import { canOpenSettings, isGuildManager } from './authority';
import { panelTranslate, type PanelContext } from './panel-context';
import { previewSettingsChanges } from './panel-diff';
import {
  DESTINATION_CHANNEL_TYPES,
  SCOPE_CHANNEL_TYPES,
  SettingsInputError,
  expectedFieldTypes,
  listOf,
  readSubmission,
} from './panel-fields';
import { referencedImages, settingsForm, type SettingsForm } from './panel-forms';
import { parsePanelId, type PanelId } from './panel-id';
import {
  PANEL_ENTRIES,
  canEnableInPlace,
  entryVisible,
  opensModal,
  panelEntry,
  type PanelTab,
} from './panel-registry';
import {
  buildFormModal,
  decodeView,
  encodeView,
  entryForForm,
  formLabel,
  renderPanel,
  type PanelNotice,
  type PanelView,
} from './panel-view';
import { readSettingsPath, writeSettingsPath } from './paths';
import type { GuildSettingsChange, GuildSettingsService } from './service';
import type { GuildSettingsSession, SettingsFormValues } from './session';

export interface SettingsPanelHost {
  readonly guildSettings: GuildSettingsService | undefined;
  readonly translator: Translator;
  readonly logger: Logger | undefined;
}
export type SettingsSelectInteraction =
  StringSelectMenuInteraction | RoleSelectMenuInteraction | ChannelSelectMenuInteraction;
type ComponentInteraction = ButtonInteraction | SettingsSelectInteraction | ModalSubmitInteraction;
type SettingsInteraction = ComponentInteraction | ChatInputCommandInteraction;
type GuildInteraction = SettingsInteraction | AutocompleteInteraction;

/** The `/settings` option that jumps straight to one entry. */
export const SETTINGS_FEATURE_OPTION = 'feature';

const actorFor = async (
  interaction: GuildInteraction,
  fetchMember: boolean,
): Promise<GuildSettingsActor> => {
  if (!interaction.guild || !interaction.guildId || !interaction.member)
    throw new GuildSettingsError('forbidden');
  const member = fetchMember
    ? await interaction.guild.members.fetch({ user: interaction.user.id, force: true })
    : interaction.member;
  const roleIds = member instanceof GuildMember ? [...member.roles.cache.keys()] : member.roles;
  const manager = isGuildManager(
    interaction.guild.ownerId,
    interaction.user.id,
    member instanceof GuildMember ? member.permissions : interaction.memberPermissions,
  );
  const messageId = 'message' in interaction ? interaction.message?.id : undefined;
  return {
    botId: interaction.applicationId,
    guildId: interaction.guildId,
    userId: interaction.user.id,
    manager,
    roleIds,
    ...(messageId === undefined ? {} : { messageId }),
  };
};
const serviceFor = (host: SettingsPanelHost): GuildSettingsService => {
  if (!host.guildSettings) throw new GuildSettingsError('unavailable');
  return host.guildSettings;
};
const committedFor = (service: GuildSettingsService, guildId: string): GuildSettingsSnapshot => {
  const snapshot = service.committed(guildId);
  if (!snapshot) throw new GuildSettingsError('unavailable');
  return snapshot;
};
const errorText = (host: SettingsPanelHost, locale: string, code: string): string =>
  host.translator.t(`errors:settings.${code}`, undefined, locale.startsWith('en') ? 'en' : 'zh-TW');
const reportError = async (
  interaction: GuildInteraction,
  host: SettingsPanelHost,
  error: unknown,
): Promise<void> => {
  if (interaction.isAutocomplete()) return;
  if (!(error instanceof GuildSettingsError)) {
    await replyForError(interaction, host, error, 'errors:settings.failed', interaction.guildId);
    return;
  }
  logError(host.logger, interaction.guildId, error);
  await sendFailureText(interaction, errorText(host, interaction.locale, error.code));
};

const visibleChannels = (interaction: GuildInteraction): ReadonlySet<string> => {
  if (!interaction.guild || !interaction.member) return new Set();
  return new Set(
    interaction.guild.channels.cache
      .filter(
        (channel) =>
          channel.permissionsFor(interaction.user.id)?.has(PermissionFlagsBits.ViewChannel) ===
          true,
      )
      .keys(),
  );
};
/** Whether the bot can post an output in `channelId`, judged from the channel cache. */
const destinationUsable = (interaction: GuildInteraction, channelId: string): boolean => {
  const channel = interaction.guild?.channels.cache.get(channelId);
  const me = interaction.guild?.members.me;
  return (
    channel !== undefined &&
    me !== undefined &&
    me !== null &&
    !channel.isThread() &&
    (channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement) &&
    channel
      .permissionsFor(me)
      ?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ]) === true
  );
};
const contextFor = (
  interaction: GuildInteraction,
  host: SettingsPanelHost,
  actor: GuildSettingsActor,
  snapshot: GuildSettingsSnapshot,
): PanelContext => ({
  actor,
  capabilities: serviceFor(host).capabilities,
  t: panelTranslate(host.translator, interaction.locale),
  committed: snapshot.settings,
  revision: snapshot.revision,
  visibleChannelIds: visibleChannels(interaction),
  availableRoleIds: new Set(interaction.guild?.roles.cache.keys() ?? []),
  memberIds: new Set(interaction.guild?.members.cache.keys() ?? []),
  destinationUsable: (channelId) => destinationUsable(interaction, channelId),
  botCanManageGuild:
    interaction.guild?.members.me?.permissions?.has(PermissionFlagsBits.ManageGuild) === true,
});

const checkChannels = async (
  interaction: ComponentInteraction,
  values: readonly string[],
  destination: boolean,
): Promise<void> => {
  if (!interaction.guild || !/^\d{17,20}$/.test(interaction.user.id))
    throw new GuildSettingsError('invalid');
  if (values.length === 0) return;
  const member = await interaction.guild.members.fetch({ user: interaction.user.id, force: true });
  const allowed = new Set<ChannelType>(
    destination ? DESTINATION_CHANNEL_TYPES : SCOPE_CHANNEL_TYPES,
  );
  if (values.length > (destination ? 1 : 25)) throw new GuildSettingsError('invalid');
  for (const id of values) {
    if (!/^\d{17,20}$/.test(id)) throw new GuildSettingsError('invalid');
    const channel = await interaction.guild.channels.fetch(id);
    if (
      !channel ||
      channel.guildId !== interaction.guildId ||
      !allowed.has(channel.type) ||
      !channel.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel)
    )
      throw new GuildSettingsError('invalid');
  }
};
const checkRoles = async (
  interaction: ComponentInteraction,
  ids: readonly string[],
  editorRoles: boolean,
): Promise<void> => {
  if (!interaction.guild || ids.length > 25 || new Set(ids).size !== ids.length)
    throw new GuildSettingsError('invalid');
  for (const id of ids) {
    const role = /^\d{17,20}$/.test(id) ? await interaction.guild.roles.fetch(id) : null;
    if (
      !role ||
      role.guild.id !== interaction.guildId ||
      role.id === interaction.guildId ||
      (editorRoles && role.managed)
    )
      throw new GuildSettingsError('invalid');
  }
};
/** Selected users must be current human members of this guild. */
const checkUsers = async (
  interaction: ComponentInteraction,
  ids: readonly string[],
  label: string,
  hint: string,
): Promise<void> => {
  if (!interaction.guild || ids.length > 25 || new Set(ids).size !== ids.length)
    throw new GuildSettingsError('invalid');
  for (const id of ids) {
    if (!/^\d{17,20}$/.test(id)) throw new GuildSettingsError('invalid');
    const member = await interaction.guild.members
      .fetch({ user: id, force: true })
      .catch((error: unknown) => {
        if (isUnknownMemberError(error)) return null;
        throw error;
      });
    if (!member || member.user.bot) throw new SettingsInputError(label, hint, id);
  }
};
const checkResources = async (
  interaction: ComponentInteraction,
  form: SettingsForm,
  values: SettingsFormValues,
  ctx: PanelContext,
): Promise<void> => {
  for (const { field, destination } of form.channels ?? [])
    await checkChannels(interaction, listOf(values, field), destination);
  for (const { field, editor } of form.roles ?? [])
    await checkRoles(interaction, listOf(values, field), editor);
  for (const field of form.users ?? [])
    await checkUsers(
      interaction,
      listOf(values, field),
      ctx.t('field.reviewer_users'),
      ctx.t('claim_reviewer_users_hint'),
    );
};

/**
 * Download, validate and store each upload of `form`; the field's value
 * becomes the stored image name that `apply` records.
 */
const storeUploads = async (
  interaction: ModalSubmitInteraction,
  form: SettingsForm,
  values: SettingsFormValues,
  images: GuildImageStore | undefined,
  guildId: string,
  ctx: PanelContext,
): Promise<SettingsFormValues> => {
  if (!form.uploads?.length) return values;
  if (!images) throw new GuildSettingsError('unavailable');
  const stored: Record<string, string | readonly string[]> = { ...values };
  for (const upload of form.uploads) {
    const files = interaction.fields.getUploadedFiles(upload.field, false);
    const file = files?.first();
    const refuse = (name: string) =>
      new SettingsInputError(ctx.t(upload.label), ctx.t(upload.hint), name);
    if (!file || files?.size !== 1) throw refuse('');
    try {
      if (file.size > GUILD_IMAGE_MAX_BYTES) throw new GuildImageError('too_large');
      const bytes = await images.download(file.url);
      stored[upload.field] = [await images.save(upload.kind, guildId, bytes)];
    } catch (error) {
      if (error instanceof GuildImageError) throw refuse(file.name);
      throw error;
    }
  }
  return stored;
};

/** How long an unreferenced image is kept, so "Undo" can still restore it. */
const IMAGE_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Best effort: a failed cleanup leaves files that the next save retries. */
const pruneImages = async (
  form: SettingsForm,
  host: SettingsPanelHost,
  guildId: string,
  settings: GuildSettings,
): Promise<void> => {
  const kind = form.prunes ?? form.uploads?.[0]?.kind;
  const images = host.guildSettings?.images;
  if (kind === undefined || images === undefined) return;
  try {
    await images.prune(kind, guildId, referencedImages(kind, settings), IMAGE_RETENTION_MS);
  } catch (error) {
    logError(host.logger, guildId, error);
  }
};

/** A form is usable only through a row this editor can see on this deployment. */
const formUsable = (form: SettingsForm, ctx: PanelContext): boolean => {
  const entry = entryForForm(form.id);
  return entry !== undefined && entryVisible(entry, ctx) && form.available(ctx);
};

const defaultView = (session: GuildSettingsSession, tab: PanelTab = 'chat'): PanelView =>
  decodeView(session.view) ?? { kind: 'tab', tab };
const render = (
  session: GuildSettingsSession,
  ctx: PanelContext,
  view: PanelView,
  notice: PanelNotice | undefined,
  audit: GuildSettingsSnapshot['audit'],
) => {
  session.view = encodeView(view);
  return v2Edit(renderPanel(session, ctx, view, notice, audit));
};

const changeLines = (change: GuildSettingsChange, ctx: PanelContext): string =>
  previewSettingsChanges(change.before, change.snapshot.settings, change.paths, ctx.t, {
    visibleChannelIds: ctx.visibleChannelIds,
    availableRoleIds: ctx.availableRoleIds,
    memberIds: ctx.memberIds,
    manager: ctx.actor.manager,
  });
const savedNotice = (
  session: GuildSettingsSession,
  label: string,
  formId: string,
  change: GuildSettingsChange,
  ctx: PanelContext,
): PanelNotice => {
  if (change.paths.length === 0)
    return { tone: 'info', text: ctx.t('notice.unchanged', { label }) };
  const token = randomBytes(6).toString('base64url');
  session.undo = {
    token,
    form: formId,
    revision: change.snapshot.revision,
    after: cloneSettings(change.snapshot.settings),
    before: cloneSettings(change.before),
    paths: [...change.paths],
  };
  return {
    tone: 'success',
    text: `${ctx.t('notice.saved', { label })}\n${changeLines(change, ctx)}`,
    action: { action: 'undo', detail: token, label: ctx.t('button.undo') },
  };
};
const failureNotice = (
  error: GuildSettingsError,
  form: SettingsForm | undefined,
  host: SettingsPanelHost,
  interaction: GuildInteraction,
  ctx: PanelContext,
): PanelNotice => {
  const retry =
    form && (error.code === 'invalid' || error.code === 'conflict')
      ? { action: 'retry', detail: form.id, label: ctx.t('button.retry') }
      : undefined;
  const reason =
    error instanceof SettingsInputError
      ? ctx.t('notice.invalid_input', {
          field: error.field,
          hint: error.hint,
          value: escapeMarkdown(error.value.slice(0, 50)),
        })
      : errorText(host, interaction.locale, error.code);
  return {
    tone: error.code === 'conflict' || error.code === 'pending' ? 'warning' : 'error',
    text: ctx.t('notice.not_saved', { reason }),
    ...(retry ? { action: retry } : {}),
  };
};

const showForm = async (
  interaction: ButtonInteraction | ChatInputCommandInteraction,
  service: GuildSettingsService,
  session: GuildSettingsSession,
  actor: GuildSettingsActor,
  form: SettingsForm,
  ctx: PanelContext,
  values?: SettingsFormValues,
): Promise<void> => {
  if (!formUsable(form, ctx)) throw new GuildSettingsError('forbidden');
  const { nonce } = service.beginModal(session.id, actor, form.id);
  await interaction.showModal(
    buildFormModal(session, form, nonce, values ?? form.read(ctx.committed, ctx), ctx),
  );
};

/** Tabs, pages, history pages, and opening entries or forms: memory only. */
const navigate = async (
  interaction: ButtonInteraction,
  host: SettingsPanelHost,
  id: PanelId,
): Promise<void> => {
  const service = serviceFor(host);
  const actor = await actorFor(interaction, false);
  const session = service.peekSession(id.sessionId, actor);
  const snapshot = committedFor(service, actor.guildId);
  const ctx = contextFor(interaction, host, actor, snapshot);
  let view: PanelView;
  if (id.action === 'tab' || id.action === 'back') {
    const tab = (['chat', 'moderation', 'activities', 'server'] as const).find(
      (candidate) => candidate === id.detail,
    );
    if (!tab) throw new GuildSettingsError('invalid');
    view = { kind: 'tab', tab };
  } else if (id.action === 'history') {
    const page = Number.parseInt(id.detail, 10);
    if (!Number.isInteger(page) || page < 0) throw new GuildSettingsError('invalid');
    view = { kind: 'history', page };
  } else if (id.action === 'open' || id.action === 'fix') {
    const entry = panelEntry(id.detail);
    if (!entry) throw new GuildSettingsError('invalid');
    if (!entryVisible(entry, ctx)) throw new GuildSettingsError('forbidden');
    const form = opensModal(entry) ? settingsForm(entry.forms[0] ?? '') : undefined;
    if (form) return showForm(interaction, service, session, actor, form, ctx);
    view = entry.view ? { kind: 'history', page: 0 } : { kind: 'page', entry: entry.id };
  } else {
    const form = settingsForm(id.detail);
    if (!form) throw new GuildSettingsError('invalid');
    const retry =
      id.action === 'retry' && session.retry?.form === form.id ? session.retry.values : undefined;
    return showForm(interaction, service, session, actor, form, ctx, retry);
  }
  await interaction.update(render(session, ctx, view, undefined, snapshot.audit));
};

/** Re-render after a write, with the latest snapshot the service holds. */
const afterWrite = async (
  interaction: ButtonInteraction | ModalSubmitInteraction,
  host: SettingsPanelHost,
  session: GuildSettingsSession,
  actor: GuildSettingsActor,
  fallback: GuildSettingsSnapshot,
  view: PanelView,
  notice: (ctx: PanelContext) => PanelNotice,
): Promise<void> => {
  const snapshot = serviceFor(host).committed(actor.guildId) ?? fallback;
  const ctx = contextFor(interaction, host, actor, snapshot);
  await interaction.editReply(render(session, ctx, view, notice(ctx), snapshot.audit));
};

const submitForm = async (
  interaction: ModalSubmitInteraction,
  host: SettingsPanelHost,
  id: PanelId,
): Promise<void> => {
  const form = settingsForm(id.detail);
  if (!form || !id.nonce) throw new GuildSettingsError('invalid');
  const fromMessage = interaction.isFromMessage();
  if (fromMessage) await interaction.deferUpdate();
  else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const service = serviceFor(host);
  const actor = await actorFor(interaction, true);
  const session = await service.consumeModalNonce(id.sessionId, actor, id.nonce, form.id);
  const before = committedFor(service, actor.guildId);
  const ctx = contextFor(interaction, host, actor, before);
  if (!formUsable(form, ctx)) throw new GuildSettingsError('forbidden');
  const entry = entryForForm(form.id);
  const current = defaultView(session, entry?.tab);
  let view = current;
  let notice: (after: PanelContext) => PanelNotice;
  try {
    const values = readSubmission(
      interaction.fields,
      expectedFieldTypes(form.fields(form.read(session.base, ctx), ctx)),
    );
    session.retry = { form: form.id, values };
    await checkResources(interaction, form, values, ctx);
    const submitted = await storeUploads(
      interaction,
      form,
      values,
      service.images,
      actor.guildId,
      ctx,
    );
    const draft = cloneSettings(session.base);
    form.apply(draft, submitted, ctx);
    const change = await service.commitChange(
      session.id,
      actor,
      session.base,
      session.baseRevision,
      draft,
    );
    delete session.retry;
    await pruneImages(form, host, actor.guildId, change.snapshot.settings);
    if (current.kind === 'page' && current.entry === entry?.id)
      view = { kind: 'page', entry: current.entry, edited: form.id };
    notice = (after) => savedNotice(session, formLabel(form, after), form.id, change, after);
  } catch (error) {
    if (!(error instanceof GuildSettingsError)) throw error;
    logError(host.logger, interaction.guildId, error);
    notice = (after) => failureNotice(error, form, host, interaction, after);
  }
  await afterWrite(interaction, host, session, actor, before, view, notice);
  if (!fromMessage) {
    const message = await interaction.fetchReply();
    await service.bindMessage(session.id, actor, message.id);
  }
};

/** "Turn on" for a disabled simple feature, and "Undo" for the last save. */
const quickChange = async (
  interaction: ButtonInteraction,
  host: SettingsPanelHost,
  id: PanelId,
): Promise<void> => {
  await interaction.deferUpdate();
  const service = serviceFor(host);
  const actor = await actorFor(interaction, true);
  const session = await service.getSession(id.sessionId, actor);
  const before = committedFor(service, actor.guildId);
  const ctx = contextFor(interaction, host, actor, before);
  const view = defaultView(session);
  let notice: (after: PanelContext) => PanelNotice;
  try {
    if (id.action === 'on') {
      const entry = panelEntry(id.detail);
      if (!entry?.feature || !entryVisible(entry, ctx) || !canEnableInPlace(entry, ctx))
        throw new GuildSettingsError('forbidden');
      const feature = entry.feature;
      const draft = cloneSettings(before.settings);
      draft.features[feature].enabled = true;
      const change = await service.commitChange(
        session.id,
        actor,
        before.settings,
        before.revision,
        draft,
      );
      notice = (after) =>
        savedNotice(session, after.t(entry.label), `scope-${feature}`, change, after);
    } else {
      const undo = session.undo;
      if (!undo || undo.token !== id.detail) {
        notice = (after) => ({ tone: 'info', text: after.t('notice.undo_expired') });
      } else {
        const next = cloneSettings(undo.after);
        for (const path of undo.paths)
          writeSettingsPath(next, path, readSettingsPath(undo.before, path));
        const change = await service.commitChange(
          session.id,
          actor,
          undo.after,
          undo.revision,
          next,
        );
        delete session.undo;
        const form = settingsForm(undo.form);
        notice = (after) => ({
          tone: 'success',
          text: `${after.t('notice.undone', { label: form ? formLabel(form, after) : '' })}\n${changeLines(change, after)}`,
        });
      }
    }
  } catch (error) {
    if (!(error instanceof GuildSettingsError)) throw error;
    logError(host.logger, interaction.guildId, error);
    notice = (after) =>
      id.action === 'undo' && error.code === 'conflict'
        ? { tone: 'warning', text: after.t('notice.undo_conflict') }
        : failureNotice(error, undefined, host, interaction, after);
  }
  await afterWrite(interaction, host, session, actor, before, view, notice);
};

export const handleSettingsInteraction = async (
  interaction: ComponentInteraction,
  host: SettingsPanelHost,
): Promise<void> => {
  try {
    const id = parsePanelId(interaction.customId);
    if (!id) throw new GuildSettingsError('invalid');
    if (interaction.isModalSubmit()) return await submitForm(interaction, host, id);
    // Selects belonged to the retired draft panel; its sessions cannot exist any more.
    if (!interaction.isButton()) throw new GuildSettingsError('expired');
    if (id.action === 'on' || id.action === 'undo') return await quickChange(interaction, host, id);
    if (['tab', 'back', 'history', 'open', 'fix', 'edit', 'retry'].includes(id.action))
      return await navigate(interaction, host, id);
    throw new GuildSettingsError('expired');
  } catch (error) {
    await reportError(interaction, host, error);
  }
};

/**
 * Open a modal entry straight from `/settings feature:<entry>` when the
 * snapshot is cached; `false` means the caller should open the panel.
 */
const openEntryModal = async (
  interaction: ChatInputCommandInteraction,
  host: SettingsPanelHost,
  entryId: string,
): Promise<boolean> => {
  const entry = panelEntry(entryId);
  const service = host.guildSettings;
  if (!entry || !opensModal(entry) || !service || !interaction.guildId) return false;
  const snapshot = service.committed(interaction.guildId);
  if (!snapshot) return false;
  const actor = await actorFor(interaction, false);
  const ctx = contextFor(interaction, host, actor, snapshot);
  const form = settingsForm(entry.forms[0] ?? '');
  if (!form || !entryVisible(entry, ctx) || !form.available(ctx)) return false;
  const session = service.openCached(actor);
  session.view = encodeView({ kind: 'tab', tab: entry.tab });
  await showForm(interaction, service, session, actor, form, ctx);
  return true;
};

/**
 * Panel renders judge listed members from the member cache so navigation
 * never waits on Discord; opening the panel loads the listed ones first.
 * Best-effort: a failed lookup only leaves those members shown as gone.
 */
const cacheListedMembers = async (
  interaction: ChatInputCommandInteraction,
  host: SettingsPanelHost,
  settings: GuildSettings,
): Promise<void> => {
  const guild = interaction.guild;
  const missing = settings.threadManagement.claimReviewerUserIds.filter(
    (id) => !guild?.members.cache.has(id),
  );
  if (!guild || missing.length === 0) return;
  try {
    await guild.members.fetch({ user: missing });
  } catch (error) {
    logError(host.logger, interaction.guildId, error);
  }
};

export const openSettingsPanel = async (
  interaction: ChatInputCommandInteraction,
  host: SettingsPanelHost,
): Promise<void> => {
  const entryId = getOptionalString(interaction, SETTINGS_FEATURE_OPTION);
  try {
    if (entryId !== undefined && (await openEntryModal(interaction, host, entryId))) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!interaction.guildId) {
      await interaction.editReply({ content: errorText(host, interaction.locale, 'guild_only') });
      return;
    }
    const service = serviceFor(host);
    const actor = await actorFor(interaction, true);
    const session = await service.open(actor);
    const snapshot = committedFor(service, actor.guildId);
    await cacheListedMembers(interaction, host, snapshot.settings);
    const ctx = contextFor(interaction, host, actor, snapshot);
    const entry = entryId === undefined ? undefined : panelEntry(entryId);
    const reachable = entry !== undefined && entryVisible(entry, ctx);
    const view: PanelView = !reachable
      ? { kind: 'tab', tab: 'chat' }
      : entry.view
        ? { kind: 'history', page: 0 }
        : opensModal(entry)
          ? { kind: 'tab', tab: entry.tab }
          : { kind: 'page', entry: entry.id };
    const notice: PanelNotice | undefined =
      entryId !== undefined && !reachable
        ? { tone: 'warning', text: ctx.t('notice.entry_unavailable') }
        : undefined;
    await interaction.editReply(render(session, ctx, view, notice, snapshot.audit));
    const message = await interaction.fetchReply();
    await service.bindMessage(session.id, actor, message.id);
  } catch (error) {
    await reportError(interaction, host, error);
  }
};

/** `/settings feature` suggestions: the entries this member can open, from memory. */
export const settingsEntrySuggestions = async (
  interaction: AutocompleteInteraction,
  host: SettingsPanelHost,
): Promise<{ name: string; value: string }[]> => {
  const service = host.guildSettings;
  const snapshot = interaction.guildId ? service?.committed(interaction.guildId) : undefined;
  if (!service || !snapshot) return [];
  const actor = await actorFor(interaction, false);
  if (!canOpenSettings(actor, snapshot.settings)) return [];
  const ctx = contextFor(interaction, host, actor, snapshot);
  const query = interaction.options.getFocused().trim().toLowerCase();
  return PANEL_ENTRIES.filter((entry) => entryVisible(entry, ctx))
    .map((entry) => ({
      name: `${ctx.t(`tab.${entry.tab}`)} › ${ctx.t(entry.label)}`,
      value: entry.id,
    }))
    .filter(
      (choice) =>
        query === '' || choice.name.toLowerCase().includes(query) || choice.value.includes(query),
    )
    .slice(0, 25);
};
