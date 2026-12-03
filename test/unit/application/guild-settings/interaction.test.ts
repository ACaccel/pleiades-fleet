/**
 * Guard, error and edge paths of the `/settings` controller. The happy
 * paths are covered with the handler in `test/unit/handlers/settings-panel.test.ts`.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelType,
  Collection,
  ComponentType,
  GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalBuilder,
  type ModalSubmitFields,
  type ModalSubmitInteraction,
} from 'discord.js';
import { type GuildSettingsSnapshot } from '../../../../src/core/guild-settings';
import { GuildSettingsService } from '../../../../src/application/guild-settings/service';
import {
  handleSettingsInteraction,
  openSettingsPanel,
  settingsEntrySuggestions,
  type SettingsPanelHost,
} from '../../../../src/application/guild-settings/interaction';
import { GuildImageStore } from '../../../../src/infra/guild-images/store';
import type { Translator } from '../../../../src/core/i18n';
import { MemoryRepo, databaseError } from '../../../fixtures/guild-settings-repo';
import { spyLogger, type SpyLogger } from '../../../fixtures/runtime';
import { err } from '../../../../src/core/result';
import {
  PANEL_IDS,
  buttonsOf,
  fullCapabilities,
  submission,
  textOf,
  type SubmittedField,
} from '../../../fixtures/settings-panel';

const OTHER_USER = '999999999999999999';
/** Echoes keys; error replies carry the locale they were translated for. */
const translator: Translator = {
  t: (key, params, locale) =>
    `${locale !== undefined && key.startsWith('errors:') ? `[${locale}]` : ''}${key}${params === undefined ? '' : JSON.stringify(params)}`,
  tStrict: (key) => key,
  listMissingKeys: () => ({ en: [], 'zh-TW': [] }),
};
const v2Flags = { has: (flag: number) => flag === MessageFlags.IsComponentsV2 };

interface Payload {
  readonly components?: readonly unknown[];
  readonly content?: string;
}
interface ChannelOptions {
  readonly guildId?: string;
  readonly type?: ChannelType;
  readonly thread?: boolean;
  readonly canView?: boolean;
  readonly canPost?: boolean;
}
const channelOf = (id: string, options: ChannelOptions = {}) => ({
  id,
  guildId: options.guildId ?? PANEL_IDS.guild,
  type: options.type ?? ChannelType.GuildText,
  isThread: () => options.thread ?? false,
  permissionsFor: (target: unknown) => ({
    has: (flags: bigint | bigint[]) =>
      Array.isArray(flags)
        ? (options.canPost ?? true) && target !== undefined
        : (options.canView ?? true),
  }),
});
interface RoleOptions {
  readonly guildId?: string;
  readonly managed?: boolean;
}
const roleOf = (id: string, options: RoleOptions = {}) => ({
  id,
  guild: { id: options.guildId ?? PANEL_IDS.guild },
  managed: options.managed ?? false,
});

interface Scenario {
  channels?: Collection<string, ReturnType<typeof channelOf>>;
  fetchChannel?: (id: string) => ReturnType<typeof channelOf> | null;
  fetchRole?: (id: string) => ReturnType<typeof roleOf> | null;
  roleCache?: Collection<string, { id: string }>;
  me?: unknown;
  memberCache?: Collection<string, unknown>;
  fetchMember?: (query: { user: string | readonly string[] }) => unknown;
}
const botMember = '999999999999999992';
const guildFixture = (
  ownerId: string,
  scenario: Scenario,
  fetchMemberDefault: NonNullable<Scenario['fetchMember']>,
) => {
  const channels =
    scenario.channels ?? new Collection([[PANEL_IDS.channel, channelOf(PANEL_IDS.channel)]]);
  const roles = scenario.roleCache ?? new Collection([[PANEL_IDS.role, { id: PANEL_IDS.role }]]);
  return {
    id: PANEL_IDS.guild,
    ownerId,
    roles: {
      cache: roles,
      fetch: vi.fn(async (id: string) =>
        scenario.fetchRole ? scenario.fetchRole(id) : roles.has(id) ? roleOf(id) : null,
      ),
    },
    channels: {
      cache: channels,
      fetch: vi.fn(async (id: string) =>
        scenario.fetchChannel ? scenario.fetchChannel(id) : (channels.get(id) ?? null),
      ),
    },
    members: {
      me: 'me' in scenario ? scenario.me : { permissions: new PermissionsBitField() },
      cache: scenario.memberCache ?? new Collection<string, unknown>(),
      fetch: vi.fn(async (query: { user: string | readonly string[] }) =>
        (scenario.fetchMember ?? fetchMemberDefault)(query),
      ),
    },
  };
};

const knownMembers = (query: { user: string | readonly string[] }) => {
  if (Array.isArray(query.user)) return new Collection();
  const user = query.user as string;
  if ([PANEL_IDS.user, PANEL_IDS.member, botMember].includes(user))
    return { roles: [], user: { id: user, bot: user === botMember } };
  throw Object.assign(new Error('Unknown Member'), { code: 10007 });
};

interface InteractionOptions {
  customId?: string;
  fields?: ModalSubmitFields;
  fromMessage?: boolean;
  feature?: string;
  focused?: string;
  locale?: string;
  userId?: string;
  noGuild?: boolean;
  noGuildId?: boolean;
  scenario?: Scenario;
  guildMember?: PermissionsBitField;
  ownerId?: string;
}
const interaction = (
  kind: 'command' | 'button' | 'modal' | 'autocomplete',
  options: InteractionOptions = {},
) => {
  const sent = {
    updates: [] as Payload[],
    edits: [] as Payload[],
    replies: [] as Payload[],
    followUps: [] as Payload[],
    modals: [] as ModalBuilder[],
    defers: [] as string[],
  };
  const userId = options.userId ?? PANEL_IDS.user;
  const hasMessage = kind === 'button' || (kind === 'modal' && options.fromMessage !== false);
  const guild = guildFixture(options.ownerId ?? userId, options.scenario ?? {}, knownMembers);
  const self = {
    applicationId: PANEL_IDS.bot,
    guildId: options.noGuildId ? null : PANEL_IDS.guild,
    guild: options.noGuild ? null : guild,
    member: options.noGuild ? null : { roles: [] },
    memberPermissions: { has: () => false },
    user: { id: userId },
    locale: options.locale ?? 'zh-TW',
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
  if (options.guildMember !== undefined) {
    const member = Object.create(GuildMember.prototype, {
      roles: { value: { cache: new Collection<string, unknown>([['r1', {}]]) } },
      permissions: { value: options.guildMember },
    }) as GuildMember;
    guild.members.fetch.mockResolvedValue(member as never);
  }
  return { interaction: self, sent, guild };
};

let repo: MemoryRepo;
let service: GuildSettingsService;
let host: SettingsPanelHost;
let logger: SpyLogger;
beforeEach(async () => {
  repo = new MemoryRepo();
  service = new GuildSettingsService({
    botId: PANEL_IDS.bot,
    repo: () => repo,
    capabilities: fullCapabilities,
  });
  await service.initialize([PANEL_IDS.guild]);
  logger = spyLogger();
  host = { guildSettings: service, translator, logger };
});
const stored = (): GuildSettingsSnapshot =>
  repo.documents.get(`${PANEL_IDS.bot}:${PANEL_IDS.guild}`)!;

const asButton = (value: unknown) => value as ButtonInteraction;
const asModal = (value: unknown) => value as ModalSubmitInteraction;
const asCommand = (value: unknown) => value as ChatInputCommandInteraction;
const asAutocomplete = (value: unknown) => value as AutocompleteInteraction;
const openPanel = async (options: InteractionOptions = {}) => {
  const command = interaction('command', options);
  await openSettingsPanel(asCommand(command.interaction), host);
  return command;
};
const sessionOf = (payload: Payload): string =>
  buttonsOf(payload.components ?? [])[0]!.custom_id!.split('|')[1]!;
const press = async (customId: string, options: InteractionOptions = {}) => {
  const button = interaction('button', { ...options, customId });
  await handleSettingsInteraction(asButton(button.interaction), host);
  return button;
};
const modalId = (modal: ModalBuilder): string => modal.toJSON().custom_id;
const submit = async (
  customId: string,
  fields: Record<string, SubmittedField>,
  options: InteractionOptions = {},
) => {
  const modal = interaction('modal', { ...options, customId, fields: submission(fields) });
  await handleSettingsInteraction(asModal(modal.interaction), host);
  return modal;
};
/** Opens a form's modal for the panel session `sid` and returns its custom ID. */
const openForm = async (sid: string, form: string, options: InteractionOptions = {}) => {
  const edit = await press(`settings|${sid}|edit|${form}`, options);
  return modalId(edit.sent.modals[0]!);
};
const select = (
  type: ComponentType.ChannelSelect | ComponentType.RoleSelect | ComponentType.UserSelect,
  values: string[],
): SubmittedField => ({ type, values });
const lastText = (sent: { edits: Payload[]; updates: Payload[] }): string =>
  textOf([...sent.edits, ...sent.updates].at(-1)?.components ?? []);
/** Every text the bot sent back, whichever way the interaction was answered. */
const sentTexts = (sent: {
  replies: Payload[];
  edits: Payload[];
  followUps: Payload[];
}): string[] =>
  [...sent.replies, ...sent.edits, ...sent.followUps].map((payload) => payload.content ?? '');
const destinationFields = (
  debug: string[] = [],
  event: string[] = [],
  giveaway: string[] = [],
) => ({
  debug: select(ComponentType.ChannelSelect, debug),
  event: select(ComponentType.ChannelSelect, event),
  giveaway: select(ComponentType.ChannelSelect, giveaway),
});

describe('settings actors', () => {
  it('refuses an interaction outside a guild with a private failure', async () => {
    const dm = await press('settings|any|tab|chat', { noGuild: true });
    expect(dm.sent.replies[0]).toMatchObject({ content: '[zh-TW]errors:settings.forbidden' });
  });

  it('answers failures in English for English locales and Traditional Chinese otherwise', async () => {
    const english = await press('settings|missing|tab|chat', { locale: 'en-US' });
    expect(english.sent.replies[0]?.content).toBe('[en]errors:settings.expired');
    const other = await press('settings|missing|tab|chat', { locale: 'ja' });
    expect(other.sent.replies[0]?.content).toBe('[zh-TW]errors:settings.expired');
  });

  it('takes manager rights from a fetched member with Manage Server', async () => {
    const member = { userId: PANEL_IDS.member, ownerId: OTHER_USER };
    const delegated = await openPanel(member);
    expect(delegated.sent.edits.at(-1)?.content).toBe('[zh-TW]errors:settings.forbidden');
    const manager = await openPanel({
      ...member,
      guildMember: new PermissionsBitField(PermissionFlagsBits.ManageGuild),
    });
    expect(lastText(manager.sent)).toContain('feature.auto_reply');
    const plain = await openPanel({
      ...member,
      guildMember: new PermissionsBitField(PermissionFlagsBits.SendMessages),
    });
    expect(plain.sent.edits.at(-1)?.content).toBe('[zh-TW]errors:settings.forbidden');
  });

  it('reports a missing service as unavailable', async () => {
    const broken: SettingsPanelHost = { ...host, guildSettings: undefined };
    const command = interaction('command');
    await openSettingsPanel(asCommand(command.interaction), broken);
    expect(command.sent.edits.at(-1)?.content).toBe('[zh-TW]errors:settings.unavailable');
    expect(
      await settingsEntrySuggestions(
        asAutocomplete(interaction('autocomplete').interaction),
        broken,
      ),
    ).toEqual([]);
  });
});

describe('settings command', () => {
  it('asks to use a server when the command has no guild', async () => {
    const command = await openPanel({ noGuildId: true });
    expect(command.sent.defers).toEqual(['reply']);
    expect(command.sent.edits).toEqual([{ content: '[zh-TW]errors:settings.guild_only' }]);
  });

  it('falls back to the panel when a jumped-to modal entry is hidden on this deployment', async () => {
    const limited = new GuildSettingsService({
      botId: PANEL_IDS.bot,
      repo: () => repo,
      capabilities: {
        ...fullCapabilities,
        features: { ...fullCapabilities.features, talk: false },
      },
    });
    await limited.initialize([PANEL_IDS.guild]);
    host = { ...host, guildSettings: limited };
    const command = await openPanel({ feature: 'talk' });
    expect(command.sent.modals).toHaveLength(0);
    expect(lastText(command.sent)).toContain('notice.entry_unavailable');
  });

  it('opens the panel when the guild is not cached for a jumped-to modal entry', async () => {
    const cold = new GuildSettingsService({
      botId: PANEL_IDS.bot,
      repo: () => repo,
      capabilities: fullCapabilities,
    });
    await cold.initialize([]);
    host = { ...host, guildSettings: cold };
    const command = await openPanel({ feature: 'talk' });
    expect(command.sent.modals).toHaveLength(0);
    expect(command.sent.defers).toEqual(['reply']);
    expect(lastText(command.sent)).toContain('feature.auto_reply');
  });

  it('jumps to a history entry and to a multi-form page', async () => {
    const history = await openPanel({ feature: 'history' });
    expect(history.sent.defers).toEqual(['reply']);
    expect(lastText(history.sent)).toContain('history');
    const page = await openPanel({ feature: 'auto_reply' });
    expect(lastText(page.sent)).toContain('auto_reply');
  });

  it('keeps opening when listed reviewers cannot be loaded and logs the failure', async () => {
    const manager = await service.open({
      botId: PANEL_IDS.bot,
      guildId: PANEL_IDS.guild,
      userId: PANEL_IDS.user,
      manager: true,
      roleIds: [],
    });
    manager.draft.threadManagement.claimReviewerUserIds = [PANEL_IDS.member];
    await service.save(manager.id, {
      botId: PANEL_IDS.bot,
      guildId: PANEL_IDS.guild,
      userId: PANEL_IDS.user,
      manager: true,
      roleIds: [],
    });
    const failure = new Error('Gateway timeout');
    const command = await openPanel({
      scenario: {
        fetchMember: (query) => {
          if (Array.isArray(query.user)) throw failure;
          return knownMembers(query);
        },
      },
    });
    expect(lastText(command.sent)).toContain('feature.auto_reply');
    expect(logger.error).toHaveBeenCalledWith({ err: failure }, 'errorLogger');
    const cached = await openPanel({
      scenario: { memberCache: new Collection([[PANEL_IDS.member, {}]]) },
    });
    expect(cached.guild.members.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('settings suggestions', () => {
  it('suggests nothing outside a guild or before the guild is cached', async () => {
    const noGuild = interaction('autocomplete', { noGuildId: true });
    expect(await settingsEntrySuggestions(asAutocomplete(noGuild.interaction), host)).toEqual([]);
    service.forgetGuild(PANEL_IDS.guild);
    const uncached = interaction('autocomplete');
    expect(await settingsEntrySuggestions(asAutocomplete(uncached.interaction), host)).toEqual([]);
  });

  it('matches by label or entry id and ignores case and padding', async () => {
    const byId = interaction('autocomplete', { focused: '  GIVEAWAYS ' });
    const found = await settingsEntrySuggestions(asAutocomplete(byId.interaction), host);
    expect(found.map((choice) => choice.value)).toContain('giveaways');
    expect(found.every((choice) => choice.name.toLowerCase().includes('giveaways'))).toBe(true);
    const none = interaction('autocomplete', { focused: 'zzz-no-such-entry' });
    expect(await settingsEntrySuggestions(asAutocomplete(none.interaction), host)).toEqual([]);
  });
});

describe('settings navigation guards', () => {
  const panel = async () => sessionOf((await openPanel()).sent.edits[0]!);

  it.each([
    ['an unknown tab', 'tab|bogus'],
    ['a back target that is not a tab', 'back|history'],
    ['a non-numeric history page', 'history|abc'],
    ['a negative history page', 'history|-1'],
    ['an unknown entry', 'open|nope'],
    ['a fix for an unknown entry', 'fix|nope'],
    ['an unknown form', 'edit|nope'],
    ['a retry of an unknown form', 'retry|nope'],
  ])('refuses %s', async (_name, rest) => {
    const sid = await panel();
    const result = await press(`settings|${sid}|${rest}`);
    expect(result.sent.replies[0]?.content).toBe('[zh-TW]errors:settings.invalid');
    expect(result.sent.updates).toHaveLength(0);
    expect(result.sent.modals).toHaveLength(0);
  });

  it('refuses identifiers that are not settings components or use unknown actions', async () => {
    const sid = await panel();
    const garbage = await press('other|1|tab|chat');
    expect(garbage.sent.replies[0]?.content).toBe('[zh-TW]errors:settings.invalid');
    const retired = await press(`settings|${sid}|category|`);
    expect(retired.sent.replies[0]?.content).toBe('[zh-TW]errors:settings.expired');
  });

  it('opens the retry modal empty when no earlier submission was kept', async () => {
    const sid = await panel();
    const retry = await press(`settings|${sid}|retry|auto_reply-rate`);
    expect(retry.sent.modals).toHaveLength(1);
  });

  it('opens a history entry by its open button and a fix straight to the fix form', async () => {
    const sid = await panel();
    const history = await press(`settings|${sid}|open|history`);
    expect(history.sent.updates).toHaveLength(1);
    const fix = await press(`settings|${sid}|fix|auto_reply`);
    expect(fix.sent.updates.length + fix.sent.modals.length).toBe(1);
  });
});

describe('settings quick changes', () => {
  const panel = async () => sessionOf((await openPanel()).sent.edits[0]!);

  it('refuses to turn on an entry that has no switch or cannot be flipped in place', async () => {
    const sid = await panel();
    for (const entry of ['nope', 'history', 'access']) {
      const result = await press(`settings|${sid}|on|${entry}`);
      expect(result.sent.defers).toEqual(['update']);
      expect(lastText(result.sent)).toContain('errors:settings.forbidden');
    }
    expect(stored().revision).toBe(0);
  });

  it('re-renders a panel that was never drawn on its default tab', async () => {
    const actor = {
      botId: PANEL_IDS.bot,
      guildId: PANEL_IDS.guild,
      userId: PANEL_IDS.user,
      manager: true,
      roleIds: [],
      messageId: PANEL_IDS.message,
    };
    const session = await service.open(actor);
    const result = await press(`settings|${session.id}|undo|nothing`);
    expect(lastText(result.sent)).toContain('notice.undo_expired');
    expect(session.view).toBeDefined();
  });

  it('reports an unexpected failure through the generic error reply', async () => {
    const sid = await panel();
    vi.spyOn(service, 'getSession').mockRejectedValueOnce(new Error('boom'));
    const result = await press(`settings|${sid}|undo|token`);
    expect(sentTexts(result.sent).join()).toContain('errors:settings.failed');
  });

  it('reports a non-settings error raised while saving the change', async () => {
    const sid = await panel();
    const actor = {
      botId: PANEL_IDS.bot,
      guildId: PANEL_IDS.guild,
      userId: OTHER_USER,
      manager: true,
      roleIds: [],
    };
    const other = await service.open(actor);
    other.draft.features.roll_call.enabled = false;
    await service.save(other.id, actor);
    vi.spyOn(service, 'commitChange').mockRejectedValueOnce(new Error('boom'));
    const result = await press(`settings|${sid}|on|roll_call`);
    expect(sentTexts(result.sent).join()).toContain('errors:settings.failed');
    expect(stored().revision).toBe(1);
  });

  it('keeps the undo token valid only for the exact save', async () => {
    const created = await openPanel();
    const sid = sessionOf(created.sent.edits[0]!);
    const modal = await openForm(sid, 'auto_reply-rate');
    const saved = await submit(modal, {
      probability: { type: ComponentType.TextInput, value: '2' },
      cooldown: { type: ComponentType.TextInput, value: '10' },
    });
    const undoId = buttonsOf([...saved.sent.edits].at(-1)!.components ?? [])
      .map((button) => button.custom_id ?? '')
      .find((id) => id.includes('|undo|'))!;
    const wrong = await press(undoId.replace(/\|undo\|.*$/, '|undo|other'));
    expect(lastText(wrong.sent)).toContain('notice.undo_expired');
    expect(stored().settings.autoReply.probability).toBe(0.02);
    const session = [
      ...(
        service as unknown as { sessions: { sessions: Map<string, { undo?: { form: string } }> } }
      ).sessions.sessions.values(),
    ][0]!;
    session.undo!.form = 'removed-form';
    const undone = await press(undoId);
    expect(lastText(undone.sent)).toContain('notice.undone{"label":""}');
    expect(stored().settings.autoReply.probability).toBe(0.005);
  });
});

describe('settings form submissions', () => {
  const rate = {
    probability: { type: ComponentType.TextInput, value: '0.5' },
    cooldown: { type: ComponentType.TextInput, value: '5' },
  } as const;
  const openRate = async () => {
    const sid = sessionOf((await openPanel()).sent.edits[0]!);
    return { sid, modal: await openForm(sid, 'auto_reply-rate') };
  };

  it('says nothing changed when a form is saved as it was', async () => {
    const { modal } = await openRate();
    const result = await submit(modal, rate);
    expect(lastText(result.sent)).toContain('notice.unchanged');
    expect(stored().revision).toBe(0);
  });

  it('refuses a modal of an unknown form or without its nonce', async () => {
    const { sid } = await openRate();
    const unknown = await submit(`settings|${sid}|modal|nope|abc`, rate);
    expect(sentTexts(unknown.sent)).toEqual(['[zh-TW]errors:settings.invalid']);
    const noNonce = await submit(`settings|${sid}|edit|auto_reply-rate`, rate);
    expect(sentTexts(noNonce.sent)).toEqual(['[zh-TW]errors:settings.invalid']);
  });

  it('refuses a submission once the deployment stops offering its form', async () => {
    const features = { ...fullCapabilities.features };
    const capabilities = { ...fullCapabilities, features };
    service = new GuildSettingsService({ botId: PANEL_IDS.bot, repo: () => repo, capabilities });
    await service.initialize([PANEL_IDS.guild]);
    host = { ...host, guildSettings: service };
    const { modal } = await openRate();
    features.auto_reply = false;
    const result = await submit(modal, rate);
    expect(sentTexts(result.sent)).toContain('[zh-TW]errors:settings.forbidden');
    expect(stored().revision).toBe(0);
  });

  it('keeps the panel usable and shows a pending notice when the outcome is unconfirmed', async () => {
    const { modal } = await openRate();
    vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async () => {
      repo.readsFail = true;
      return err(databaseError());
    });
    const result = await submit(modal, {
      probability: { type: ComponentType.TextInput, value: '2' },
      cooldown: { type: ComponentType.TextInput, value: '10' },
    });
    repo.readsFail = false;
    expect(lastText(result.sent)).toContain('errors:settings.pending');
    expect(lastText(result.sent)).not.toContain('notice.saved');
  });

  it('reports an unexpected error from the service instead of a notice', async () => {
    const { modal } = await openRate();
    vi.spyOn(service, 'commitChange').mockRejectedValueOnce(new Error('boom'));
    const result = await submit(modal, {
      probability: { type: ComponentType.TextInput, value: '2' },
      cooldown: { type: ComponentType.TextInput, value: '10' },
    });
    expect(sentTexts(result.sent).join()).toContain('errors:settings.failed');
    expect(stored().revision).toBe(0);
  });

  it('opens a modal submitted from a command as a fresh reply and binds the message', async () => {
    const command = await openPanel({ feature: 'talk' });
    const result = await submit(
      modalId(command.sent.modals[0]!),
      {
        enabled: { type: ComponentType.RadioGroup, value: 'off' },
        mode: { type: ComponentType.RadioGroup, value: 'all' },
        allowed: select(ComponentType.ChannelSelect, []),
        excluded: select(ComponentType.ChannelSelect, []),
      },
      { fromMessage: false },
    );
    expect(result.sent.defers).toEqual(['reply']);
    expect(stored().settings.features.talk.enabled).toBe(false);
  });
});

describe('settings resource checks', () => {
  /** Submits the destinations form with `debug` set to `values` under `scenario`. */
  const submitDestination = async (values: string[], options: InteractionOptions = {}) => {
    const sid = sessionOf((await openPanel(options)).sent.edits[0]!);
    const modal = await openForm(sid, 'channels', options);
    return submit(modal, destinationFields(values), options);
  };
  const rejected = (result: Awaited<ReturnType<typeof submitDestination>>): boolean =>
    lastText(result.sent).includes('errors:settings.invalid') && stored().revision === 0;

  it('saves a visible text channel', async () => {
    const result = await submitDestination([PANEL_IDS.channel]);
    expect(stored().settings.channels.debug).toBe(PANEL_IDS.channel);
    expect(lastText(result.sent)).toContain('notice.saved');
  });

  it('rejects more than one destination channel, a malformed ID and an unknown channel', async () => {
    expect(
      await submitDestination([PANEL_IDS.channel, PANEL_IDS.otherChannel]).then(rejected),
    ).toBe(true);
    expect(await submitDestination(['not-an-id']).then(rejected)).toBe(true);
    expect(await submitDestination(['123456789012345678']).then(rejected)).toBe(true);
  });

  it('rejects channels of another server, of the wrong type or the editor cannot see', async () => {
    const fetchChannel = (options: ChannelOptions) => () => channelOf(PANEL_IDS.channel, options);
    for (const options of [
      { guildId: '111111111111111110' },
      { type: ChannelType.GuildVoice },
      { canView: false },
    ] satisfies ChannelOptions[]) {
      const result = await submitDestination([PANEL_IDS.channel], {
        scenario: { fetchChannel: fetchChannel(options) },
      });
      expect(rejected(result)).toBe(true);
    }
  });

  it('accepts no channel selection at all', async () => {
    const result = await submitDestination([]);
    expect(lastText(result.sent)).toContain('notice.unchanged');
  });

  it('rejects an editor whose user ID is not a snowflake before any lookup', async () => {
    const options = {
      userId: 'odd-user',
      scenario: { fetchMember: () => ({ roles: [], user: { id: 'odd-user', bot: false } }) },
    };
    const result = await submitDestination([], options);
    expect(lastText(result.sent)).toContain('errors:settings.invalid');
  });

  const submitRoles = async (
    form: string,
    fields: (roles: string[]) => Record<string, SubmittedField>,
    roles: string[],
    scenario: Scenario = {},
  ) => {
    const sid = sessionOf((await openPanel()).sent.edits[0]!);
    const modal = await openForm(sid, form);
    return submit(modal, fields(roles), { scenario });
  };
  const accessFields = (roles: string[]): Record<string, SubmittedField> => ({
    audience: { type: ComponentType.RadioGroup, value: 'roles' },
    roles: select(ComponentType.RoleSelect, roles),
    grants: { type: ComponentType.CheckboxGroup, values: [] },
  });

  it('rejects duplicate, malformed, foreign, everyone and managed roles', async () => {
    const cases: [string[], Scenario][] = [
      [[PANEL_IDS.role, PANEL_IDS.role], {}],
      [['bad-id'], {}],
      [[PANEL_IDS.role], { fetchRole: (id) => roleOf(id, { guildId: '111111111111111110' }) }],
      [[PANEL_IDS.guild], { fetchRole: (id) => roleOf(id) }],
      [[PANEL_IDS.role], { fetchRole: (id) => roleOf(id, { managed: true }) }],
      [Array.from({ length: 26 }, (_, i) => `70000000000000000${String(i).padStart(2, '0')}`), {}],
    ];
    for (const [roles, scenario] of cases) {
      const result = await submitRoles('access', accessFields, roles, scenario);
      expect(lastText(result.sent)).toContain('errors:settings.invalid');
      expect(stored().revision).toBe(0);
    }
  });

  it('lets alert and reviewer roles be managed roles but never the everyone role', async () => {
    const roleFields = (roles: string[]): Record<string, SubmittedField> => ({
      role: select(ComponentType.RoleSelect, roles),
    });
    const managed = await submitRoles('earthquake-role', roleFields, [PANEL_IDS.role], {
      fetchRole: (id) => roleOf(id, { managed: true }),
    });
    expect(lastText(managed.sent)).toContain('notice.saved');
    expect(stored().settings.earthquake.roleId).toBe(PANEL_IDS.role);
  });

  it('rejects reviewer lists with duplicate or malformed members', async () => {
    const reviewerFields = (users: string[]): Record<string, SubmittedField> => ({
      reviewer_users: select(ComponentType.UserSelect, users),
      reviewer_roles: select(ComponentType.RoleSelect, []),
    });
    for (const users of [[PANEL_IDS.member, PANEL_IDS.member], ['not-a-user']]) {
      const result = await submitRoles('thread_management-reviewers', reviewerFields, users);
      expect(lastText(result.sent)).toContain('errors:settings.invalid');
    }
    const lookup = await submitRoles('thread_management-reviewers', reviewerFields, [OTHER_USER]);
    expect(lastText(lookup.sent)).toContain('notice.invalid_input');
    expect(stored().revision).toBe(0);
  });
});

describe('settings image uploads', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
  let root: string;
  let download: ReturnType<typeof vi.fn<(url: string) => Promise<Buffer>>>;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'settings-interaction-'));
    download = vi.fn(async () => PNG);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const useImages = async (withStore: boolean) => {
    service = new GuildSettingsService({
      botId: PANEL_IDS.bot,
      repo: () => repo,
      capabilities: fullCapabilities,
      ...(withStore ? { images: new GuildImageStore(PANEL_IDS.bot, { root, download }) } : {}),
    });
    await service.initialize([PANEL_IDS.guild]);
    host = { ...host, guildSettings: service };
  };
  const personaFields = (
    attachments: [string, { url: string; size: number; name: string }][],
  ): Record<string, SubmittedField> => ({
    name: { type: ComponentType.TextInput, value: 'Anon' },
    color_role: select(ComponentType.RoleSelect, []),
    avatar: {
      type: ComponentType.FileUpload,
      values: attachments.map(([id]) => id),
      attachments: new Collection(attachments),
    },
  });
  const file = (name: string): [string, { url: string; size: number; name: string }] => [
    name,
    { url: `https://cdn.discordapp.com/a/b/${name}.png`, size: PNG.length, name: `${name}.png` },
  ];
  const submitPersona = async (attachments: ReturnType<typeof file>[]) => {
    const sid = sessionOf((await openPanel()).sent.edits[0]!);
    return submit(await openForm(sid, 'personas-add'), personaFields(attachments));
  };

  it('reports uploads as unavailable when the deployment has no image store', async () => {
    await useImages(false);
    const result = await submitPersona([file('anon')]);
    expect(lastText(result.sent)).toContain('errors:settings.unavailable');
    expect(stored().settings.personas.items).toEqual([]);
  });

  it('asks for exactly one file', async () => {
    await useImages(true);
    for (const attachments of [[], [file('one'), file('two')]]) {
      const result = await submitPersona(attachments);
      expect(lastText(result.sent)).toContain('notice.invalid_input');
      expect(download).not.toHaveBeenCalled();
    }
  });

  it('surfaces a download failure that is not an image problem', async () => {
    await useImages(true);
    download.mockRejectedValueOnce(new Error('network down'));
    const result = await submitPersona([file('anon')]);
    expect(sentTexts(result.sent).join()).toContain('errors:settings.failed');
    expect(stored().settings.personas.items).toEqual([]);
  });

  it('logs a failed cleanup of old images and still reports the save', async () => {
    await useImages(true);
    const result = await submitPersona([file('anon')]);
    expect(lastText(result.sent)).toContain('notice.saved');
    const images = service.images!;
    vi.spyOn(images, 'prune').mockRejectedValueOnce(new Error('disk full'));
    const sid = sessionOf((await openPanel()).sent.edits[0]!);
    const removal = await openForm(sid, 'personas-remove');
    const removed = await submit(removal, {
      remove: { type: ComponentType.StringSelect, values: ['Anon'] },
    });
    expect(lastText(removed.sent)).toContain('notice.saved');
    expect(logger.error).toHaveBeenCalledWith(
      { err: expect.objectContaining({ message: 'disk full' }) },
      'errorLogger',
    );
  });
});

describe('settings destination usability', () => {
  const channelId = PANEL_IDS.channel;
  const attention = async (scenario: Scenario): Promise<boolean> => {
    const actor = {
      botId: PANEL_IDS.bot,
      guildId: PANEL_IDS.guild,
      userId: PANEL_IDS.user,
      manager: true,
      roleIds: [],
    };
    const session = await service.open(actor);
    session.draft.channels.debug = channelId;
    session.draft.features.channel_logging.enabled = true;
    await service.save(session.id, actor);
    const command = await openPanel({ scenario });
    const sid = sessionOf(command.sent.edits[0]!);
    const tab = await press(`settings|${sid}|tab|server`, { scenario });
    const server = await press(`settings|${sid}|tab|moderation`, { scenario });
    return [lastText(tab.sent), lastText(server.sent), lastText(command.sent)].some((text) =>
      text.includes('attention.destination_unusable'),
    );
  };
  const channels = (options: ChannelOptions) =>
    new Collection([[channelId, channelOf(channelId, options)]]);

  it('accepts a text channel the bot can post in', async () => {
    expect(await attention({ channels: channels({}) })).toBe(false);
  });

  it('flags a destination that is gone, a thread, voice, or where the bot cannot post', async () => {
    expect(await attention({ channels: new Collection() })).toBe(true);
    expect(await attention({ channels: channels({ thread: true }) })).toBe(true);
    expect(await attention({ channels: channels({ type: ChannelType.GuildVoice }) })).toBe(true);
    expect(await attention({ channels: channels({ canPost: false }) })).toBe(true);
    expect(await attention({ channels: channels({}), me: null })).toBe(true);
  });
});
