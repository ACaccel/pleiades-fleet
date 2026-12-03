/** Entertainment command switches and cooldowns. */
import { ENTERTAINMENT_COMMANDS, type EntertainmentCommand } from '../../../core/guild-settings';
import { canEdit } from '../panel-context';
import { checkboxes, listOf, numberOf, textField } from '../panel-fields';
import { ids, list, raw, type SettingsForm } from './common';

const SLASH_COMMANDS = ENTERTAINMENT_COMMANDS.filter((command) => !command.startsWith('menu_'));
const MENU_COMMANDS = ENTERTAINMENT_COMMANDS.filter((command) => command.startsWith('menu_'));
const cooldownForm = (
  id: string,
  group: string,
  commands: readonly EntertainmentCommand[],
): SettingsForm => ({
  id,
  group,
  authority: 'entertainment.gay.cooldownSeconds',
  available: (ctx) => canEdit(ctx, 'entertainment.gay.cooldownSeconds'),
  summary: (settings, ctx) => {
    const cooled = commands.filter(
      (command) => settings.entertainment[command].cooldownSeconds > 0,
    );
    return cooled.length
      ? cooled
          .map((command) =>
            ctx.t('summary.cooldown_item', {
              command: ctx.t(`entertainment_command.${command}`),
              seconds: settings.entertainment[command].cooldownSeconds,
            }),
          )
          .join(ctx.t('summary.separator'))
      : ctx.t('summary.no_cooldown');
  },
  read: (settings) =>
    Object.fromEntries(
      commands.map((command) => [command, String(settings.entertainment[command].cooldownSeconds)]),
    ),
  fields: (values, ctx) =>
    commands.map((command) =>
      textField(
        command,
        ctx.t(`entertainment_command.${command}`),
        raw(values, command),
        ctx.t('cooldown_range'),
      ),
    ),
  apply: (draft, values, ctx) => {
    for (const command of commands)
      draft.entertainment[command].cooldownSeconds = numberOf(values, command, {
        min: 0,
        max: 86400,
        integer: true,
        label: ctx.t(`entertainment_command.${command}`),
        hint: ctx.t('cooldown_range'),
      });
  },
});
export const entertainmentForms = (): SettingsForm[] => [
  {
    id: 'entertainment-commands',
    group: 'group.commands',
    authority: 'entertainment.gay.enabled',
    available: (ctx) => canEdit(ctx, 'entertainment.gay.enabled'),
    summary: (settings, ctx) => {
      const off = ENTERTAINMENT_COMMANDS.filter(
        (command) => !settings.entertainment[command].enabled,
      );
      return off.length
        ? ctx.t('summary.commands_off', {
            list: list(
              off.map((command) => ctx.t(`entertainment_command.${command}`)),
              ctx,
            ),
          })
        : ctx.t('summary.commands_all_on');
    },
    read: (settings) => ({
      commands: ENTERTAINMENT_COMMANDS.filter((command) => settings.entertainment[command].enabled),
    }),
    fields: (values, ctx) => [
      checkboxes(
        'commands',
        ctx.t('field.commands'),
        ENTERTAINMENT_COMMANDS.map((value) => ({
          value,
          label: ctx.t(`entertainment_command.${value}`),
        })),
        ids(values, 'commands'),
      ),
    ],
    apply: (draft, values) => {
      const selected = listOf(values, 'commands', ENTERTAINMENT_COMMANDS);
      for (const command of ENTERTAINMENT_COMMANDS)
        draft.entertainment[command].enabled = selected.includes(command);
    },
  },
  cooldownForm('entertainment-slash', 'group.slash_cooldowns', SLASH_COMMANDS),
  cooldownForm('entertainment-menu', 'group.menu_cooldowns', MENU_COMMANDS),
];
