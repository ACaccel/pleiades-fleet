/**
 * Shared fixtures for the `/settings` panel: a full-capability
 * deployment, a {@link PanelContext} built from plain data, modal
 * submissions and a flattener for rendered components.
 */
import { ComponentType, ModalSubmitFields } from 'discord.js';
import {
  FEATURES,
  defaultGuildSettings,
  type GuildSettings,
  type GuildSettingsActor,
  type OperatorCapabilities,
} from '../../src/core/guild-settings';
import type {
  PanelContext,
  PanelTranslate,
} from '../../src/application/guild-settings/panel-context';
import type { GuildSettingsSession } from '../../src/application/guild-settings/session';

export const PANEL_IDS = {
  bot: '111111111111111111',
  guild: '222222222222222222',
  user: '333333333333333333',
  message: '444444444444444444',
  channel: '555555555555555555',
  otherChannel: '555555555555555556',
  hiddenChannel: '666666666666666666',
  role: '777777777777777777',
  member: '999999999999999991',
} as const;

export const fullCapabilities: OperatorCapabilities = {
  earthquake: { alerts: true, reports: true },
  features: Object.fromEntries(
    FEATURES.map((value) => [value, true]),
  ) as OperatorCapabilities['features'],
  personas: true,
  profileRotation: true,
  socialProviders: ['twitter', 'instagram', 'pixiv'],
  maxRandomProbability: 0.5,
  minCooldownSeconds: 0,
  maxPreviewUrls: 10,
};

/** A stored image name, as the guild image store writes them. */
const PANEL_IMAGE = `${'ab'.repeat(32)}.png`;

/**
 * Defaults for the full deployment plus one persona and one rotation
 * profile, so every form a
 * manager can open on a configured server is reachable.
 */
export const fullSettings = (): GuildSettings => {
  const settings = defaultGuildSettings(fullCapabilities);
  settings.personas.items = [
    { name: 'Tomori', colorRoleId: PANEL_IDS.role, avatarFile: PANEL_IMAGE },
  ];
  settings.profileRotation.profiles = [{ name: 'Spring Server', iconFile: PANEL_IMAGE }];
  return settings;
};

export const managerActor: GuildSettingsActor = {
  botId: PANEL_IDS.bot,
  guildId: PANEL_IDS.guild,
  userId: PANEL_IDS.user,
  manager: true,
  roleIds: [],
  messageId: PANEL_IDS.message,
};

/** Returns the key and, when given, its parameters, so assertions can see both. */
const keyTranslate: PanelTranslate = (key, params) =>
  params === undefined ? key : `${key}${JSON.stringify(params)}`;

export const panelContext = (
  overrides: Partial<PanelContext> & { readonly settings?: GuildSettings } = {},
): PanelContext => {
  const { settings, ...rest } = overrides;
  return {
    actor: managerActor,
    capabilities: fullCapabilities,
    t: keyTranslate,
    committed: settings ?? fullSettings(),
    revision: 3,
    visibleChannelIds: new Set([PANEL_IDS.channel, PANEL_IDS.otherChannel]),
    availableRoleIds: new Set([PANEL_IDS.role]),
    memberIds: new Set([PANEL_IDS.user, PANEL_IDS.member]),
    destinationUsable: (id) => id === PANEL_IDS.channel || id === PANEL_IDS.otherChannel,
    botCanManageGuild: true,
    ...rest,
  };
};

export const panelSession = (
  settings: GuildSettings = defaultGuildSettings(fullCapabilities),
): GuildSettingsSession => ({
  id: 'opaque_session',
  botId: PANEL_IDS.bot,
  guildId: PANEL_IDS.guild,
  userId: PANEL_IDS.user,
  messageId: PANEL_IDS.message,
  expiresAt: Date.now() + 600000,
  baseRevision: 3,
  base: structuredClone(settings),
  draft: structuredClone(settings),
  pending: false,
  saving: false,
});

export type SubmittedField =
  | { readonly type: ComponentType.TextInput; readonly value: string }
  | { readonly type: ComponentType.RadioGroup; readonly value: string | null }
  | { readonly type: ComponentType.Checkbox; readonly value: boolean }
  | {
      readonly type:
        | ComponentType.StringSelect
        | ComponentType.ChannelSelect
        | ComponentType.RoleSelect
        | ComponentType.UserSelect
        | ComponentType.CheckboxGroup;
      readonly values: readonly string[];
    }
  | {
      readonly type: ComponentType.FileUpload;
      readonly values: readonly string[];
      /** The uploads by ID, as discord.js resolves them. */
      readonly attachments: ReadonlyMap<
        string,
        { readonly url: string; readonly size: number; readonly name: string }
      >;
    };

/** A modal submission as discord.js parses it from the interaction payload. */
export const submission = (fields: Readonly<Record<string, SubmittedField>>): ModalSubmitFields =>
  Reflect.construct(ModalSubmitFields, [
    Object.entries(fields).map(([customId, field]) => ({
      type: ComponentType.Label,
      id: 0,
      component: { id: 0, customId, ...field },
    })),
  ]) as ModalSubmitFields;

interface FlatComponent {
  readonly type: number;
  readonly custom_id?: string;
  readonly label?: string;
  readonly style?: number;
  readonly disabled?: boolean;
  readonly content?: string;
}
/** Every component of a rendered message, nested ones included, as JSON. */
const flatten = (components: readonly unknown[]): FlatComponent[] => {
  const out: FlatComponent[] = [];
  const visit = (component: unknown): void => {
    const json = (
      typeof (component as { toJSON?: unknown }).toJSON === 'function'
        ? (component as { toJSON: () => unknown }).toJSON()
        : component
    ) as Record<string, unknown>;
    out.push(json as unknown as FlatComponent);
    for (const child of (json.components as unknown[] | undefined) ?? []) visit(child);
    if (json.accessory) visit(json.accessory);
  };
  components.forEach(visit);
  return out;
};
export const buttonsOf = (components: readonly unknown[]): FlatComponent[] =>
  flatten(components).filter((component) => component.type === ComponentType.Button);
export const textOf = (components: readonly unknown[]): string =>
  flatten(components)
    .map((component) => component.content ?? '')
    .join('\n');
