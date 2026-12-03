/**
 * Command metadata contract and i18n resolution.
 *
 * Split out of `commands/index.ts` so it carries no dependency on the
 * generated handler registry — handler subclasses, the deploy CLI, and
 * unit tests can import `Command` / `CommandConfig` / `localizeCommandConfig`
 * without dragging in every handler module (which `index.ts` does via
 * `registry.generated.ts`).
 */
import type {
  ApplicationCommandOptionAllowedChannelTypes,
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  ContextMenuCommandInteraction,
  ContextMenuCommandType,
} from 'discord.js';
import type { BaseBot } from '@bot';

import type { Locale, Translator } from '../../core/i18n';

/**
 * Grouping key used by `/help` to render commands under a labelled
 * section. Stable ASCII ids (the display label is resolved from
 * `replies:help.category.<key>`), so this stays CJK-free. A command
 * that omits `category` falls into `'other'`.
 */
export type CommandCategory =
  'fun' | 'events' | 'stats' | 'community' | 'moderation' | 'utility' | 'admin' | 'ai' | 'other';

/**
 * Self-describing slash-command metadata, without display text:
 * {@link localizeCommandConfig} adds descriptions from the `commands`
 * catalog, keyed by {@link CommandConfig.name}, and context-menu names
 * from `commands:<name>.name`. Consumers that build the Discord command
 * JSON (`getCommandJsonBody`, `register.ts`) localize the config first.
 */
export interface CommandConfig {
  name: string; // command name for handler lookup and Discord registration
  type?: ContextMenuCommandType; // for context menu commands, default is Chat Input
  /** `/help` grouping key; defaults to `'other'` when a handler omits it. */
  category?: CommandCategory;
  /** Discord permission defaults; handlers must also check runtime authority. */
  defaultMemberPermissions?: bigint;
  /** Prevent invocation in direct messages when the command needs guild state. */
  guildOnly?: boolean;
  subcommands?: CommandSubcommand[];
  subcommandGroups?: CommandSubcommandGroup[];
  options?: {
    string?: CommandOption[];
    /** Whole numbers; read with `getOptionalNumber` / `getRequiredNumber`. */
    integer?: CommandOption[];
    /** Decimal numbers. */
    float?: CommandOption[];
    boolean?: CommandOption[];
    user?: CommandOption[];
    channel?: CommandOption[];
    attachment?: CommandOption[];
    /** Discord's role picker; the value is the role ID. */
    role?: CommandOption[];
  };
}

interface CommandSubcommand {
  name: string;
  options?: CommandConfig['options'];
  /**
   * `/help` lists the path only to bot admins. Display metadata only:
   * the action still authorizes every call itself.
   */
  adminOnly?: boolean;
}

interface CommandSubcommandGroup {
  name: string;
  subcommands: CommandSubcommand[];
  /** As {@link CommandSubcommand.adminOnly}, for every subcommand in the group. */
  adminOnly?: boolean;
}

interface CommandOption {
  name: string;
  required: boolean;
  choices?: CommandChoice[];
  /**
   * Have Discord query the handler's {@link Command.autocomplete} hook
   * as the member types, instead of offering a fixed list.
   *
   * **String options only**, and **mutually exclusive with `choices`** —
   * Discord rejects an option carrying both. `buildCommandJsonBody`
   * fails on either misuse rather than letting it reach the REST call.
   */
  autocomplete?: boolean;
  /** Minimum value (`integer` and `float` options only). */
  min?: number;
  /** Maximum value (`integer` and `float` options only). */
  max?: number;
  /** Minimum length (`string` options only). */
  minLength?: number;
  /** Maximum length (`string` options only); Discord caps input at 6000. */
  maxLength?: number;
  /**
   * Channel types a `channel` option accepts; defaults to the text-capable
   * guild channels and threads (`addCommandOptions`).
   */
  channelTypes?: readonly ApplicationCommandOptionAllowedChannelTypes[];
}

interface CommandChoice {
  /**
   * Display label. Optional in the pre-localisation shape: a handler
   * may omit it and let {@link localizeCommandConfig} fill it from
   * `commands:<cmd>.options.<opt>.choices.<value>`. Handlers whose
   * choice list is sourced from a colocated data file (e.g.
   * `change_avatar`) set it directly.
   */
  name?: string;
  value: string;
}

/**
 * Discord client locales that get their own descriptions and choice
 * names, and the catalog each is read from. Command and option names are
 * never localized, so a command is typed the same in every client.
 */
const DISCORD_LOCALE_CATALOGS = {
  'en-US': 'en',
  'en-GB': 'en',
  'zh-TW': 'zh-TW',
} as const satisfies Readonly<Record<string, Locale>>;

/** Per-client-locale text for a description or a choice name. */
export type CommandLocalizations = Readonly<Record<keyof typeof DISCORD_LOCALE_CATALOGS, string>>;

/**
 * A {@link CommandConfig} whose i18n-keyed metadata has been resolved
 * to concrete display strings by {@link localizeCommandConfig}. The
 * Discord command-JSON builder consumes this stricter shape so the
 * `description` fields are statically known to be present.
 */
export interface LocalizedCommandConfig extends CommandConfig {
  description: string;
  /** Absent for context-menu commands, which carry no description. */
  descriptionLocalizations?: CommandLocalizations;
  subcommands?: LocalizedCommandSubcommand[];
  subcommandGroups?: LocalizedCommandSubcommandGroup[];
  options?: {
    string?: LocalizedCommandOption[];
    integer?: LocalizedCommandOption[];
    boolean?: LocalizedCommandOption[];
    float?: LocalizedCommandOption[];
    user?: LocalizedCommandOption[];
    channel?: LocalizedCommandOption[];
    attachment?: LocalizedCommandOption[];
    role?: LocalizedCommandOption[];
  };
}

interface LocalizedCommandSubcommand extends CommandSubcommand {
  description: string;
  descriptionLocalizations?: CommandLocalizations;
  options?: LocalizedCommandConfig['options'];
}

interface LocalizedCommandSubcommandGroup extends CommandSubcommandGroup {
  description: string;
  descriptionLocalizations?: CommandLocalizations;
  subcommands: LocalizedCommandSubcommand[];
}

/** A {@link CommandOption} with its description and choices resolved. */
export interface LocalizedCommandOption extends CommandOption {
  description: string;
  descriptionLocalizations?: CommandLocalizations;
  choices?: LocalizedCommandChoice[];
}

/** A {@link CommandChoice} with its display label resolved. */
interface LocalizedCommandChoice extends CommandChoice {
  name: string;
  /** Absent for a choice whose label came with it rather than from the catalog. */
  nameLocalizations?: CommandLocalizations;
}

/**
 * What a {@link Command.autocomplete} hook hands back: the suggestions
 * Discord should offer, best first.
 *
 * The hook returns them rather than sending them, so a handler never
 * touches `AutocompleteInteraction.respond`. Discord's limits (25
 * choices, 100 characters per name and per value) and the 3-second
 * window are the dispatcher's problem, and centralising them there is
 * what keeps a hook from being able to fail the interaction.
 *
 * Deliberately narrower than discord.js's `ApplicationCommandOptionChoiceData`:
 * `value` is `string` because the flag only applies to string options,
 * and `nameLocalizations` is absent because Discord applies the same
 * 100-character ceiling to every localised name — a field the
 * dispatcher would have to bound too, and one a suggestion built from
 * stored data has no use for.
 */
export type CommandSuggestions = readonly {
  readonly name: string;
  readonly value: string;
}[];

/** The options a command, subcommand or grouped-command action takes. */
export type CommandOptions = NonNullable<CommandConfig['options']>;

/**
 * One subcommand of a `GroupedCommand`: the options it takes and the code
 * that runs it. Registration metadata (name, category, scope, permissions)
 * belongs to the top-level command; an action is never registered alone,
 * and it still authorizes every call itself.
 */
export interface CommandAction {
  readonly options?: CommandOptions;
  /** As {@link Command.validateBotConfig}; the root runs it for every action. */
  validateBotConfig?(botConfig: unknown): void;
  /** As {@link Command.autocomplete}, for this subcommand's options. */
  autocomplete?(interaction: AutocompleteInteraction, bot: BaseBot): Promise<CommandSuggestions>;
  execute(interaction: ChatInputCommandInteraction, bot: BaseBot): Promise<void>;
}

/**
 * Abstract base for every slash-command / context-menu handler.
 *
 * Command pattern: each concrete handler is a self-describing command
 * object the dispatcher invokes polymorphically through `execute`.
 */
export abstract class Command {
  public config: CommandConfig;

  public constructor() {
    this.config = { name: '' };
  }

  public setConfig(config: CommandConfig): void {
    this.config = config;
  }

  /**
   * Optional startup validation of the operator's `config.json`.
   *
   * A handler that needs a per-bot configuration block (an upstream
   * endpoint, a location id) implements this and throws when the
   * block is missing or malformed. `registerCommands` calls it once
   * per enabled command, logs the failure with its cause, and skips
   * registering that command — so a misconfiguration surfaces in the
   * boot log rather than as a puzzling reply the first time someone
   * runs the command.
   *
   * @param botConfig - the personality's parsed `config.json`.
   * @throws when the required configuration is absent or invalid.
   */
  public validateBotConfig?(botConfig: unknown): void;

  /**
   * Optional narrowing of {@link Command.config} to what this bot's
   * `config.json` supports, such as leaving out subcommands that would
   * only answer "not configured". Called after `validateBotConfig` and
   * before the command is localised and registered. Execution paths stay
   * routable so a stale registration still gets its own refusal.
   *
   * @param botConfig - the personality's parsed `config.json`.
   */
  public applyBotConfig?(botConfig: unknown): void;

  /**
   * Suggestions for the option the member is currently typing into.
   *
   * Implemented by a handler that marks one of its string options
   * `autocomplete: true`; the dispatcher routes the interaction here,
   * bounds the result to Discord's limits and answers with it. A
   * command without this hook — or one whose hook throws — offers an
   * empty list, because an autocomplete interaction cannot be replied
   * to and so has no way to report a failure to the member.
   *
   * Read the focused option with `interaction.options.getFocused()` and
   * the sibling options with the accessors in `infra/discord/options`;
   * the latter are the values as typed so far, and any of them may
   * still be absent.
   *
   * Answer fast. Discord discards a response that arrives more than
   * three seconds after the keystroke, so a hook belongs on a database
   * read or a cache, never on an upstream call.
   */
  public autocomplete?(
    interaction: AutocompleteInteraction,
    bot: BaseBot,
  ): Promise<CommandSuggestions>;

  public abstract execute(
    interaction: ChatInputCommandInteraction | ContextMenuCommandInteraction,
    bot: BaseBot,
  ): Promise<void>;
}

/**
 * Resolve a {@link CommandConfig}'s i18n-keyed metadata into a config
 * carrying concrete display strings.
 *
 * Catalog keys are derived from the command / option names:
 *   - command description -> `commands:<name>.description`
 *   - context-menu display name -> `commands:<name>.name`
 *   - option description -> `commands:<name>.options.<opt>.description`
 *   - choice label -> `commands:<name>.options.<opt>.choices.<value>`
 *
 * Display text resolves against the translator's default locale (the
 * bot's configured language); descriptions and catalog choice labels also
 * carry {@link CommandLocalizations} for Discord clients in other
 * languages. Returns a shallow copy; the input is not mutated.
 */
export const localizeCommandConfig = (
  config: CommandConfig,
  translator: Translator,
): LocalizedCommandConfig => {
  const t = (key: string): string => translator.t(key);
  const localized = (key: string): CommandLocalizations => {
    const byLocale = (locale: Locale): string => translator.t(key, undefined, locale);
    return {
      'en-US': byLocale(DISCORD_LOCALE_CATALOGS['en-US']),
      'en-GB': byLocale(DISCORD_LOCALE_CATALOGS['en-GB']),
      'zh-TW': byLocale(DISCORD_LOCALE_CATALOGS['zh-TW']),
    };
  };
  const isContextMenu = config.type !== undefined;
  const localizeOption = (opt: CommandOption, prefix: string): LocalizedCommandOption => {
    const { choices, ...rest } = opt;
    const localizedChoices = choices?.map((choice): LocalizedCommandChoice => {
      // A choice that already carries a `name` (data-file sourced)
      // keeps it; otherwise the label is resolved by stable `value`.
      if (choice.name !== undefined) return { value: choice.value, name: choice.name };
      const key = `${prefix}.options.${opt.name}.choices.${choice.value}`;
      return { value: choice.value, name: t(key), nameLocalizations: localized(key) };
    });
    const descriptionKey = `${prefix}.options.${opt.name}.description`;
    return {
      ...rest,
      description: t(descriptionKey),
      descriptionLocalizations: localized(descriptionKey),
      ...(localizedChoices ? { choices: localizedChoices } : {}),
    };
  };

  const localizeOptions = (
    options: CommandConfig['options'],
    prefix: string,
  ): LocalizedCommandConfig['options'] =>
    options
      ? Object.fromEntries(
          Object.entries(options).map(([optType, opts]) => [
            optType,
            (opts as CommandOption[]).map((opt) => localizeOption(opt, prefix)),
          ]),
        )
      : undefined;
  const prefix = `commands:${config.name}`;
  const localizedOptions = localizeOptions(config.options, prefix);
  const localizeSubcommands = (subcommands: CommandSubcommand[], parent: string) =>
    subcommands.map((subcommand) => {
      const subcommandPrefix = `${parent}.subcommands.${subcommand.name}`;
      const options = localizeOptions(subcommand.options, subcommandPrefix);
      return {
        name: subcommand.name,
        description: t(`${subcommandPrefix}.description`),
        descriptionLocalizations: localized(`${subcommandPrefix}.description`),
        ...(options ? { options } : {}),
      };
    });
  const localizedSubcommands = config.subcommands
    ? localizeSubcommands(config.subcommands, prefix)
    : undefined;
  const localizedGroups = config.subcommandGroups?.map((group) => {
    const groupPrefix = `${prefix}.groups.${group.name}`;
    return {
      name: group.name,
      description: t(`${groupPrefix}.description`),
      descriptionLocalizations: localized(`${groupPrefix}.description`),
      subcommands: localizeSubcommands(group.subcommands, groupPrefix),
    };
  });

  return {
    // A context-menu command's `config.name` is a stable ASCII id
    // (the handler directory name); its user-facing Discord name is
    // resolved from `commands:<id>.name`. Chat-input commands keep
    // their name (Discord requires a lowercase-ASCII command name,
    // which the id already is).
    name: isContextMenu ? t(`commands:${config.name}.name`) : config.name,
    ...(config.type !== undefined ? { type: config.type } : {}),
    ...(config.defaultMemberPermissions !== undefined
      ? { defaultMemberPermissions: config.defaultMemberPermissions }
      : {}),
    ...(config.guildOnly !== undefined ? { guildOnly: config.guildOnly } : {}),
    // Context-menu commands carry no description; chat-input commands do.
    description: isContextMenu ? '' : t(`commands:${config.name}.description`),
    ...(isContextMenu
      ? {}
      : { descriptionLocalizations: localized(`commands:${config.name}.description`) }),
    ...(localizedOptions ? { options: localizedOptions } : {}),
    ...(localizedGroups ? { subcommandGroups: localizedGroups } : {}),
    ...(localizedSubcommands ? { subcommands: localizedSubcommands } : {}),
  };
};
