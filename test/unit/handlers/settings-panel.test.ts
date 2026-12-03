import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Collection,
  ComponentType,
  MessageFlags,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalBuilder,
  type ModalSubmitFields,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from 'discord.js';
import {
  GuildSettingsError,
  cloneSettings,
  type GuildSettingsSnapshot,
} from '../../../src/core/guild-settings';
import { GuildSettingsService } from '../../../src/application/guild-settings/service';
import { GuildImageStore } from '../../../src/infra/guild-images/store';
import {
  handleSettingsInteraction,
  openSettingsPanel,
  settingsEntrySuggestions,
  type SettingsPanelHost,
} from '../../../src/application/guild-settings/interaction';
import SettingsCommand from '../../../src/handlers/commands/settings';
import { MemoryRepo } from '../../fixtures/guild-settings-repo';
import {
  PANEL_IDS,
  buttonsOf,
  fullCapabilities,
  submission,
  textOf,
  type SubmittedField,
} from '../../fixtures/settings-panel';
import type { Translator } from '../../../src/core/i18n';

const OTHER_USER = '999999999999999999';
const translator: Translator = {
  t: (key, params) => (params === undefined ? key : `${key}${JSON.stringify(params)}`),
  tStrict: (key) => key,
  listMissingKeys: () => ({ en: [], 'zh-TW': [] }),
};
const v2Flags = { has: (flag: number) => flag === MessageFlags.IsComponentsV2 };

interface Payload {
  readonly components?: readonly unknown[];
  readonly content?: string;
  readonly flags?: number;
}

const guildFixture = (manager: boolean) => {
  const channel = (id: string) => ({
    id,
    guildId: PANEL_IDS.guild,
    type: 0,
    isThread: () => false,
    permissionsFor: () => ({ has: () => true }),
  });
  const channels = new Collection<string, ReturnType<typeof channel>>(
    [PANEL_IDS.channel, PANEL_IDS.otherChannel].map((id) => [id, channel(id)]),
  );
  const roles = new Collection<string, { id: string }>([[PANEL_IDS.role, { id: PANEL_IDS.role }]]);
  return {
    id: PANEL_IDS.guild,
    ownerId: manager ? PANEL_IDS.user : OTHER_USER,
    roles: {
      cache: roles,
      fetch: vi.fn(async (id: string) =>
        roles.has(id) ? { id, guild: { id: PANEL_IDS.guild }, managed: false } : null,
      ),
    },
    channels: { cache: channels, fetch: vi.fn(async (id: string) => channels.get(id) ?? null) },
    members: { me: {}, cache: new Collection<string, unknown>(), fetch: fetchMember },
  };
};
const BOT_MEMBER = '999999999999999992';
/** The editor and {@link PANEL_IDS.member} are members; anyone else is unknown to the guild. */
const fetchMember = vi.fn(async (query: { user: string | readonly string[] }) => {
  if (Array.isArray(query.user)) return new Collection();
  const user = query.user as string;
  if (user === PANEL_IDS.user || user === PANEL_IDS.member || user === BOT_MEMBER)
    return { roles: [], user: { id: user, bot: user === BOT_MEMBER } };
  throw Object.assign(new Error('Unknown Member'), { code: 10007 });
});

/** One Discord interaction whose replies land in `sent`; `message` is the panel. */
const interaction = (
  kind: 'command' | 'button' | 'modal' | 'select' | 'autocomplete',
  options: {
    customId?: string;
    manager?: boolean;
    fields?: ModalSubmitFields;
    fromMessage?: boolean;
    feature?: string;
    focused?: string;
  } = {},
) => {
  const sent = {
    updates: [] as Payload[],
    edits: [] as Payload[],
    replies: [] as Payload[],
    followUps: [] as Payload[],
    modals: [] as ModalBuilder[],
    defers: [] as string[],
  };
  const hasMessage =
    kind === 'button' || kind === 'select' || (kind === 'modal' && options.fromMessage !== false);
  const self = {
    applicationId: PANEL_IDS.bot,
    guildId: PANEL_IDS.guild,
    guild: guildFixture(options.manager ?? true),
    member: { roles: [] },
    memberPermissions: { has: () => false },
    user: { id: PANEL_IDS.user },
    locale: 'zh-TW',
    customId: options.customId ?? '',
    ...(hasMessage ? { message: { id: PANEL_IDS.message, flags: v2Flags } } : {}),
    fields: options.fields,
    options: {
      get: (name: string) =>
        name === 'feature' && options.feature !== undefined ? { value: options.feature } : null,
      getFocused: () => options.focused ?? '',
    },
    deferred: false,
    replied: false,
    ephemeral: null as boolean | null,
    deferReply: vi.fn(async () => {
      self.deferred = true;
      self.ephemeral = true;
      sent.defers.push('reply');
    }),
    deferUpdate: vi.fn(async () => {
      self.deferred = true;
      sent.defers.push('update');
    }),
    update: vi.fn(async (payload: Payload) => {
      self.replied = true;
      sent.updates.push(payload);
    }),
    editReply: vi.fn(async (payload: Payload) => {
      sent.edits.push(payload);
    }),
    reply: vi.fn(async (payload: Payload) => {
      self.replied = true;
      sent.replies.push(payload);
    }),
    followUp: vi.fn(async (payload: Payload) => {
      sent.followUps.push(payload);
    }),
    fetchReply: vi.fn(async () => ({ id: PANEL_IDS.message })),
    showModal: vi.fn(async (modal: ModalBuilder) => {
      self.replied = true;
      sent.modals.push(modal);
    }),
    isButton: () => kind === 'button',
    isModalSubmit: () => kind === 'modal',
    isAutocomplete: () => kind === 'autocomplete',
    isFromMessage: () => hasMessage,
  };
  return { interaction: self, sent };
};

let repo: MemoryRepo;
let service: GuildSettingsService;
let host: SettingsPanelHost;
beforeEach(async () => {
  repo = new MemoryRepo();
  service = new GuildSettingsService({
    botId: PANEL_IDS.bot,
    repo: () => repo,
    capabilities: fullCapabilities,
  });
  await service.initialize([PANEL_IDS.guild]);
  host = { guildSettings: service, translator, logger: undefined };
});
const stored = (): GuildSettingsSnapshot =>
  repo.documents.get(`${PANEL_IDS.bot}:${PANEL_IDS.guild}`)!;
/** Change stored settings as another editor would, through the service. */
const otherEditorSaves = async (change: (settings: ReturnType<typeof cloneSettings>) => void) => {
  const actor = {
    botId: PANEL_IDS.bot,
    guildId: PANEL_IDS.guild,
    userId: OTHER_USER,
    manager: true,
    roleIds: [],
  };
  const session = await service.open(actor);
  const base = service.committed(PANEL_IDS.guild)!;
  const next = cloneSettings(base.settings);
  change(next);
  await service.commitChange(session.id, actor, base.settings, base.revision, next);
};

const asButton = (value: unknown) => value as ButtonInteraction;
const asModal = (value: unknown) => value as ModalSubmitInteraction;
const openPanel = async (feature?: string, manager = true) => {
  const command = interaction('command', { manager, ...(feature ? { feature } : {}) });
  await openSettingsPanel(command.interaction as unknown as ChatInputCommandInteraction, host);
  return command;
};
const lastPanel = (sent: { edits: Payload[]; updates: Payload[] }): Payload =>
  [...sent.edits, ...sent.updates].at(-1)!;
const buttonId = (payload: Payload, predicate: (id: string) => boolean): string => {
  const id = buttonsOf(payload.components ?? [])
    .map((button) => button.custom_id ?? '')
    .find(predicate);
  if (!id) throw new Error('button not found');
  return id;
};
const press = async (customId: string, manager = true) => {
  const button = interaction('button', { customId, manager });
  await handleSettingsInteraction(asButton(button.interaction), host);
  return button;
};
const modalId = (modal: ModalBuilder): string => modal.toJSON().custom_id;
const submitModal = async (
  customId: string,
  fields: Record<string, SubmittedField>,
  fromMessage = true,
) => {
  const modal = interaction('modal', { customId, fields: submission(fields), fromMessage });
  await handleSettingsInteraction(asModal(modal.interaction), host);
  return modal;
};
const rateFields = (probability: string, cooldown: string): Record<string, SubmittedField> => ({
  probability: { type: ComponentType.TextInput, value: probability },
  cooldown: { type: ComponentType.TextInput, value: cooldown },
});

describe('settings command', () => {
  it('registers guild-only with an autocompleted jump option and no default permission', () => {
    const command = new SettingsCommand();
    expect(command.config).toMatchObject({
      name: 'settings',
      guildOnly: true,
      options: { string: [{ name: 'feature', required: false, autocomplete: true }] },
    });
    expect(command.config.defaultMemberPermissions).toBeUndefined();
  });
  it('opens a private V2 panel on the first tab and binds it to the reply', async () => {
    const { sent } = await openPanel();
    expect(sent.defers).toEqual(['reply']);
    const panel = sent.edits[0]!;
    expect(panel.flags).toBe(MessageFlags.IsComponentsV2);
    expect(textOf(panel.components ?? [])).toContain('feature.auto_reply');
    const tab = buttonId(panel, (id) => id.endsWith('|tab|moderation'));
    const nav = await press(tab);
    expect(nav.sent.updates).toHaveLength(1);
  });
  it('refuses members without access', async () => {
    const { sent } = await openPanel(undefined, false);
    expect(sent.edits.at(-1)?.content).toBe('errors:settings.forbidden');
  });
});

describe('settings navigation answers from memory', () => {
  it('switches tabs, opens pages and returns without reading the database', async () => {
    const { sent } = await openPanel();
    const reads = vi.spyOn(repo, 'find');
    const moderation = await press(
      buttonId(sent.edits[0]!, (id) => id.endsWith('|tab|moderation')),
    );
    expect(moderation.interaction.deferUpdate).not.toHaveBeenCalled();
    const page = await press(
      buttonId(lastPanel(moderation.sent), (id) => id.endsWith('|open|moderation_vote')),
    );
    expect(textOf(lastPanel(page.sent).components ?? [])).toContain('group.threshold');
    const back = await press(buttonId(lastPanel(page.sent), (id) => id.includes('|back|')));
    expect(textOf(lastPanel(back.sent).components ?? [])).toContain('feature.guild_events');
    expect(reads).not.toHaveBeenCalled();
  });
  it('opens a prefilled modal for a simple feature without deferring or reading', async () => {
    const { sent } = await openPanel();
    const activities = await press(
      buttonId(sent.edits[0]!, (id) => id.endsWith('|tab|activities')),
    );
    const reads = vi.spyOn(repo, 'find');
    const open = await press(
      buttonId(lastPanel(activities.sent), (id) => id.endsWith('|open|roll_call')),
    );
    expect(open.interaction.deferUpdate).not.toHaveBeenCalled();
    expect(reads).not.toHaveBeenCalled();
    const modal = open.sent.modals[0]!.toJSON();
    expect(modal.components.length).toBeLessThanOrEqual(5);
    expect(JSON.stringify(modal)).toContain('"custom_id":"enabled"');
  });
  it('pages history in place', async () => {
    for (let index = 0; index < 10; index++)
      await otherEditorSaves((settings) => {
        settings.moderationVote.threshold = 10 + index;
      });
    const { sent } = await openPanel();
    const server = await press(buttonId(sent.edits[0]!, (id) => id.endsWith('|tab|server')));
    const history = await press(
      buttonId(lastPanel(server.sent), (id) => id.endsWith('|open|history')),
    );
    const next = buttonId(lastPanel(history.sent), (id) => id.endsWith('|history|1'));
    const second = await press(next);
    expect(textOf(lastPanel(second.sent).components ?? [])).toContain('"revision":2');
  });
  it('answers stale panels and retired selects privately', async () => {
    const stale = await press('settings|missing_session|tab|chat');
    expect(stale.sent.replies[0]).toMatchObject({
      content: 'errors:settings.expired',
      flags: MessageFlags.Ephemeral,
    });
    const select = interaction('select', { customId: 'settings|x|category|' });
    await handleSettingsInteraction(
      select.interaction as unknown as StringSelectMenuInteraction,
      host,
    );
    expect(select.sent.replies[0]?.content).toBe('errors:settings.expired');
  });
});

const openRateModal = async () => {
  const { sent } = await openPanel();
  const page = await press(buttonId(sent.edits[0]!, (id) => id.endsWith('|open|auto_reply')));
  const edit = await press(
    buttonId(lastPanel(page.sent), (id) => id.endsWith('|edit|auto_reply-rate')),
  );
  return { page, edit, modalCustomId: modalId(edit.sent.modals[0]!) };
};

describe('settings immediate save', () => {
  it('saves a page group on submit, marks it and offers undo', async () => {
    const { modalCustomId } = await openRateModal();
    const result = await submitModal(modalCustomId, rateFields('2', '10'));
    expect(result.sent.defers).toEqual(['update']);
    expect(stored().revision).toBe(1);
    expect(stored().settings.autoReply).toMatchObject({ probability: 0.02, cooldownSeconds: 10 });
    expect(stored().audit.at(-1)?.paths).toEqual([
      'autoReply.probability',
      'autoReply.cooldownSeconds',
    ]);
    const panel = lastPanel(result.sent);
    const text = textOf(panel.components ?? []);
    expect(text).toContain('notice.saved');
    expect(text).toContain('just_edited');
    expect(text).toContain('"before":"0.5%"');
    expect(
      buttonsOf(panel.components ?? []).some((button) => button.custom_id?.includes('|undo|')),
    ).toBe(true);
  });
  it('undoes the last save with the same checks', async () => {
    const { modalCustomId } = await openRateModal();
    const saved = await submitModal(modalCustomId, rateFields('2', '10'));
    const undo = await press(buttonId(lastPanel(saved.sent), (id) => id.includes('|undo|')));
    expect(stored().revision).toBe(2);
    expect(stored().settings.autoReply).toMatchObject({ probability: 0.005, cooldownSeconds: 5 });
    expect(textOf(lastPanel(undo.sent).components ?? [])).toContain('notice.undone');
    const again = await press(buttonId(lastPanel(saved.sent), (id) => id.includes('|undo|')));
    expect(textOf(lastPanel(again.sent).components ?? [])).toContain('notice.undo_expired');
    expect(stored().revision).toBe(2);
  });
  it('refuses to undo fields someone changed since', async () => {
    const { modalCustomId } = await openRateModal();
    const saved = await submitModal(modalCustomId, rateFields('2', '10'));
    await otherEditorSaves((settings) => {
      settings.autoReply.cooldownSeconds = 30;
    });
    const undo = await press(buttonId(lastPanel(saved.sent), (id) => id.includes('|undo|')));
    expect(textOf(lastPanel(undo.sent).components ?? [])).toContain('notice.undo_conflict');
    expect(stored().settings.autoReply.cooldownSeconds).toBe(30);
  });
  it('reports a conflicting save and refills the form with the submitted values', async () => {
    const { modalCustomId } = await openRateModal();
    await otherEditorSaves((settings) => {
      settings.autoReply.probability = 0.1;
    });
    const result = await submitModal(modalCustomId, rateFields('3', '7'));
    expect(stored().settings.autoReply.probability).toBe(0.1);
    const panel = lastPanel(result.sent);
    expect(textOf(panel.components ?? [])).toContain('errors:settings.conflict');
    const retry = await press(buttonId(panel, (id) => id.endsWith('|retry|auto_reply-rate')));
    const json = JSON.stringify(retry.sent.modals[0]!.toJSON());
    expect(json).toContain('"value":"3"');
    expect(json).toContain('"value":"7"');
    await submitModal(modalId(retry.sent.modals[0]!), rateFields('3', '7'));
    expect(stored().settings.autoReply).toMatchObject({ probability: 0.03, cooldownSeconds: 7 });
  });
  it('merges a save onto unrelated newer changes', async () => {
    const { modalCustomId } = await openRateModal();
    await otherEditorSaves((settings) => {
      settings.moderationVote.threshold = 9;
    });
    await submitModal(modalCustomId, rateFields('1', '5'));
    expect(stored().settings.moderationVote.threshold).toBe(9);
    expect(stored().settings.autoReply.probability).toBe(0.01);
  });
  it('rejects invalid input with a fill-in-again notice that keeps what was typed', async () => {
    const { modalCustomId } = await openRateModal();
    const result = await submitModal(modalCustomId, rateFields('150', '5'));
    expect(stored().revision).toBe(0);
    const panel = lastPanel(result.sent);
    const text = textOf(panel.components ?? []);
    expect(text).toContain('notice.not_saved');
    expect(text).toContain('\\"value\\":\\"150\\"');
    const retry = await press(buttonId(panel, (id) => id.endsWith('|retry|auto_reply-rate')));
    expect(JSON.stringify(retry.sent.modals[0]!.toJSON())).toContain('"value":"150"');
  });
  it('binds each modal to its one-use nonce and form', async () => {
    const { modalCustomId } = await openRateModal();
    const forged = modalCustomId.replace('auto_reply-rate', 'moderation-timing');
    const wrong = await submitModal(forged, {
      window: { type: ComponentType.TextInput, value: '60' },
      duration: { type: ComponentType.TextInput, value: '1' },
    });
    expect(wrong.sent.followUps[0]?.content).toBe('errors:settings.forbidden');
    expect(stored().revision).toBe(0);
    const reopened = await openRateModal();
    const modalCustomIdAgain = reopened.modalCustomId;
    await submitModal(modalCustomIdAgain, rateFields('2', '10'));
    const replay = await submitModal(modalCustomIdAgain, rateFields('4', '10'));
    expect(replay.sent.followUps[0]?.content).toBe('errors:settings.forbidden');
    expect(stored().settings.autoReply.probability).toBe(0.02);
  });
  it('turns a disabled simple feature on in place', async () => {
    await otherEditorSaves((settings) => {
      settings.features.roll_call.enabled = false;
    });
    const { sent } = await openPanel();
    const tab = await press(buttonId(sent.edits[0]!, (id) => id.endsWith('|tab|activities')));
    const on = await press(buttonId(lastPanel(tab.sent), (id) => id.endsWith('|on|roll_call')));
    expect(on.sent.defers).toEqual(['update']);
    expect(stored().settings.features.roll_call.enabled).toBe(true);
    expect(textOf(lastPanel(on.sent).components ?? [])).toContain('notice.saved');
  });
  it('rejects channels outside the guild before saving', async () => {
    const { sent } = await openPanel();
    const tab = await press(buttonId(sent.edits[0]!, (id) => id.endsWith('|tab|activities')));
    const open = await press(buttonId(lastPanel(tab.sent), (id) => id.endsWith('|open|roll_call')));
    const result = await submitModal(modalId(open.sent.modals[0]!), {
      enabled: { type: ComponentType.RadioGroup, value: 'on' },
      mode: { type: ComponentType.RadioGroup, value: 'allowlist' },
      allowed: { type: ComponentType.ChannelSelect, values: ['123456789012345678'] },
      excluded: { type: ComponentType.ChannelSelect, values: [] },
    });
    expect(stored().revision).toBe(0);
    expect(textOf(lastPanel(result.sent).components ?? [])).toContain('errors:settings.invalid');
  });
});

describe('settings claim reviewers', () => {
  const reviewerFields = (users: readonly string[]): Record<string, SubmittedField> => ({
    reviewer_users: { type: ComponentType.UserSelect, values: users },
    reviewer_roles: { type: ComponentType.RoleSelect, values: [PANEL_IDS.role] },
  });
  const openReviewerForm = async () => {
    const { sent } = await openPanel();
    expect(textOf(sent.edits[0]!.components ?? [])).not.toContain('attention.claim_reviewers');
    const tab = await press(buttonId(sent.edits[0]!, (id) => id.endsWith('|tab|moderation')));
    const page = await press(
      buttonId(lastPanel(tab.sent), (id) => id.endsWith('|open|thread_management')),
    );
    const edit = await press(
      buttonId(lastPanel(page.sent), (id) => id.endsWith('|edit|thread_management-reviewers')),
    );
    return modalId(edit.sent.modals[0]!);
  };
  it('opens the reviewer form from the thread management page and saves members and roles', async () => {
    const result = await submitModal(await openReviewerForm(), reviewerFields([PANEL_IDS.member]));
    expect(stored().settings.threadManagement).toEqual({
      claimReviewerUserIds: [PANEL_IDS.member],
      claimReviewerRoleIds: [PANEL_IDS.role],
    });
    expect(textOf(lastPanel(result.sent).components ?? [])).not.toContain(
      'attention.claim_reviewers',
    );
  });
  it.each([
    ['not a member', OTHER_USER],
    ['a bot', BOT_MEMBER],
  ])('rejects a reviewer who is %s before saving', async (_name, user) => {
    const result = await submitModal(await openReviewerForm(), reviewerFields([user]));
    expect(stored().revision).toBe(0);
    const text = textOf(lastPanel(result.sent).components ?? []);
    expect(text).toContain('notice.invalid_input');
    expect(text).toContain(user);
  });
  it('surfaces a member lookup failure instead of rejecting the selection', async () => {
    const customId = await openReviewerForm();
    const original = fetchMember.getMockImplementation()!;
    fetchMember.mockImplementation(async (query) => {
      if (query.user === PANEL_IDS.member) throw new Error('Gateway timeout');
      return original(query);
    });
    const result = await submitModal(customId, reviewerFields([PANEL_IDS.member]));
    expect(stored().revision).toBe(0);
    fetchMember.mockImplementation(original);
    expect(result.sent.followUps[0]?.content ?? '').not.toContain('notice.saved');
    expect(result.sent.edits.map((edit) => textOf(edit.components ?? [])).join()).not.toContain(
      'notice.saved',
    );
  });
});

describe('settings jump option and permissions', () => {
  it('opens a simple feature modal straight from the command', async () => {
    const command = interaction('command', { feature: 'talk' });
    const reads = vi.spyOn(repo, 'find');
    await openSettingsPanel(command.interaction as unknown as ChatInputCommandInteraction, host);
    expect(command.sent.defers).toEqual([]);
    expect(reads).not.toHaveBeenCalled();
    const custom = modalId(command.sent.modals[0]!);
    const result = await submitModal(
      custom,
      {
        enabled: { type: ComponentType.RadioGroup, value: 'off' },
        mode: { type: ComponentType.RadioGroup, value: 'all' },
        allowed: { type: ComponentType.ChannelSelect, values: [] },
        excluded: { type: ComponentType.ChannelSelect, values: [] },
      },
      false,
    );
    expect(result.sent.defers).toEqual(['reply']);
    expect(stored().settings.features.talk.enabled).toBe(false);
    expect(textOf(lastPanel(result.sent).components ?? [])).toContain('notice.saved');
    expect(result.interaction.fetchReply).toHaveBeenCalled();
  });
  it('opens a multi-parameter feature page from the command', async () => {
    const { sent } = await openPanel('moderation_vote');
    expect(textOf(sent.edits[0]!.components ?? [])).toContain('group.voter_roles');
  });
  it('falls back to the panel with a notice for an unknown or hidden entry', async () => {
    const { sent } = await openPanel('nonexistent');
    expect(textOf(sent.edits[0]!.components ?? [])).toContain('notice.entry_unavailable');
  });
  it('suggests only entries the member may open', async () => {
    const manager = interaction('autocomplete', { focused: 'feature.moderation' });
    const all = await settingsEntrySuggestions(
      manager.interaction as unknown as AutocompleteInteraction,
      host,
    );
    expect(all.map((choice) => choice.value)).toContain('moderation_vote');
    const outsider = interaction('autocomplete', { manager: false });
    expect(
      await settingsEntrySuggestions(
        outsider.interaction as unknown as AutocompleteInteraction,
        host,
      ),
    ).toEqual([]);
    await otherEditorSaves((settings) => {
      settings.access = { mode: 'everyone', roleIds: [], categories: ['auto_reply'] };
    });
    const editor = interaction('autocomplete', { manager: false });
    const offered = await settingsEntrySuggestions(
      editor.interaction as unknown as AutocompleteInteraction,
      host,
    );
    expect(offered.map((choice) => choice.value)).toEqual(['auto_reply', 'history']);
  });
  it('denies a delegated editor manager-only entries and saves', async () => {
    await otherEditorSaves((settings) => {
      settings.access = { mode: 'everyone', roleIds: [], categories: ['auto_reply'] };
    });
    const { sent } = await openPanel(undefined, false);
    const session = buttonsOf(sent.edits[0]!.components ?? [])[0]!.custom_id!.split('|')[1];
    const denied = await press(`settings|${session}|open|moderation_vote`, false);
    expect(denied.sent.replies[0]).toMatchObject({ content: 'errors:settings.forbidden' });
    const form = await press(`settings|${session}|edit|moderation-threshold`, false);
    expect(form.sent.modals).toHaveLength(0);
    expect(form.sent.replies[0]?.content).toBe('errors:settings.forbidden');
  });
  it('reports a service outage without breaking the V2 panel', async () => {
    const { sent } = await openPanel();
    const tab = buttonId(sent.edits[0]!, (id) => id.endsWith('|tab|activities'));
    const button = interaction('button', { customId: tab });
    const broken: SettingsPanelHost = { ...host, guildSettings: undefined };
    await handleSettingsInteraction(asButton(button.interaction), broken);
    expect(button.sent.replies[0]?.content).toBe('errors:settings.unavailable');
    const save = interaction('button', { customId: tab.replace('|tab|activities', '|on|talk') });
    vi.spyOn(service, 'getSession').mockRejectedValueOnce(new GuildSettingsError('pending'));
    await handleSettingsInteraction(asButton(save.interaction), host);
    expect(save.sent.edits).toHaveLength(0);
    expect(save.sent.followUps[0]?.content).toBe('errors:settings.pending');
  });
});

describe('settings forms of hidden rows', () => {
  it('refuses a form whose row the deployment does not offer', async () => {
    const limited = new GuildSettingsService({
      botId: PANEL_IDS.bot,
      repo: () => repo,
      capabilities: {
        ...fullCapabilities,
        features: { ...fullCapabilities.features, auto_reply: false },
      },
    });
    await limited.initialize([PANEL_IDS.guild]);
    host = { ...host, guildSettings: limited };
    const { sent } = await openPanel();
    const session = buttonsOf(sent.edits[0]!.components ?? [])[0]!.custom_id!.split('|')[1];
    const forged = await press(`settings|${session}|edit|auto_reply-rate`);
    expect(forged.sent.modals).toHaveLength(0);
    expect(forged.sent.replies[0]?.content).toBe('errors:settings.forbidden');
  });
});

describe('settings image uploads', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
  let root: string;
  let download: ReturnType<typeof vi.fn<(url: string) => Promise<Buffer>>>;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'settings-uploads-'));
    download = vi.fn(async () => PNG);
    service = new GuildSettingsService({
      botId: PANEL_IDS.bot,
      repo: () => repo,
      capabilities: fullCapabilities,
      images: new GuildImageStore(PANEL_IDS.bot, { root, download }),
    });
    await service.initialize([PANEL_IDS.guild]);
    host = { guildSettings: service, translator, logger: undefined };
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const openAddPersona = async () => {
    const { sent } = await openPanel();
    const page = await press(buttonId(sent.edits[0]!, (id) => id.endsWith('|open|personas')));
    const edit = await press(
      buttonId(lastPanel(page.sent), (id) => id.endsWith('|edit|personas-add')),
    );
    return modalId(edit.sent.modals[0]!);
  };
  const personaFields = (size = PNG.length): Record<string, SubmittedField> => ({
    name: { type: ComponentType.TextInput, value: 'Anon' },
    color_role: { type: ComponentType.RoleSelect, values: [PANEL_IDS.role] },
    avatar: {
      type: ComponentType.FileUpload,
      values: ['att-1'],
      attachments: new Collection([
        ['att-1', { url: 'https://cdn.discordapp.com/a/b/anon.png', size, name: 'anon.png' }],
      ]),
    },
  });

  it('stores the upload and saves the persona with its stored name', async () => {
    const result = await submitModal(await openAddPersona(), personaFields());
    expect(download).toHaveBeenCalledWith('https://cdn.discordapp.com/a/b/anon.png');
    const persona = stored().settings.personas.items[0];
    expect(persona).toMatchObject({ name: 'Anon', colorRoleId: PANEL_IDS.role });
    expect(persona?.avatarFile).toMatch(/^[0-9a-f]{64}\.png$/);
    const directory = path.join(root, 'personas', PANEL_IDS.guild, PANEL_IDS.bot);
    expect(await readdir(directory)).toEqual([persona?.avatarFile]);
    expect(textOf(lastPanel(result.sent).components ?? [])).toContain('notice.saved');
  });

  it('refuses an oversized or non-image upload without saving', async () => {
    const oversized = await submitModal(await openAddPersona(), personaFields(9 * 1024 * 1024));
    expect(download).not.toHaveBeenCalled();
    expect(textOf(lastPanel(oversized.sent).components ?? [])).toContain('notice.not_saved');
    download.mockResolvedValueOnce(Buffer.from('<svg/>'));
    const text = await submitModal(await openAddPersona(), personaFields());
    expect(textOf(lastPanel(text.sent).components ?? [])).toContain('notice.invalid_input');
    expect(stored().settings.personas.items).toEqual([]);
  });
});
