import type { AutocompleteInteraction, ChatInputCommandInteraction } from 'discord.js';
import type { BaseBot } from '@bot';
import { Command, type CommandAction, type CommandConfig } from './command';
import { replyTranslated } from '../reply-translated';
import { disabledRoutesOf } from './disabled-routes';

interface CommandRoute {
  readonly group?: string;
  readonly name: string;
  readonly action: CommandAction;
  /** Hide the path from non-admins in `/help`; the action still authorizes. */
  readonly adminOnly?: boolean;
  /**
   * Leave the path out of the registered command for bots whose
   * `config.json` makes it useless. Registration only: the action still
   * answers when a stale registration invokes it.
   */
  readonly isAvailable?: (botConfig: unknown) => boolean;
}

interface GroupedCommandConfig {
  readonly name: string;
  readonly category: CommandConfig['category'];
  readonly guildOnly?: boolean;
  readonly routes: readonly CommandRoute[];
}

/** Compose existing actions without broadening their runtime authorization. */
export class GroupedCommand extends Command {
  private readonly routes: readonly CommandRoute[];

  private readonly baseConfig: Omit<GroupedCommandConfig, 'routes'>;

  private disabled: ReadonlySet<string> = new Set();

  constructor({ routes, ...config }: GroupedCommandConfig) {
    super();
    this.routes = routes;
    this.baseConfig = config;
    this.setConfig(this.buildConfig(routes));
    if (routes.some((route) => route.action.autocomplete !== undefined)) {
      this.autocomplete = async (interaction, bot) =>
        (await this.resolve(interaction)?.autocomplete?.(interaction, bot)) ?? [];
    }
  }

  private buildConfig(routes: readonly CommandRoute[]): CommandConfig {
    const config = this.baseConfig;
    const subcommands: NonNullable<CommandConfig['subcommands']> = [];
    const groups: NonNullable<CommandConfig['subcommandGroups']> = [];
    const seen = new Set<string>();
    for (const route of routes) {
      const key = `${route.group ?? ''}/${route.name}`;
      if (seen.has(key)) throw new TypeError(`Duplicate command route: ${config.name}/${key}`);
      seen.add(key);
      const { options } = route.action;
      const subcommand = {
        name: route.name,
        ...(options ? { options } : {}),
        ...(route.adminOnly === true ? { adminOnly: true } : {}),
      };
      if (route.group === undefined) subcommands.push(subcommand);
      else {
        let group = groups.find((entry) => entry.name === route.group);
        if (!group) {
          group = { name: route.group, subcommands: [] };
          groups.push(group);
        }
        group.subcommands.push(subcommand);
      }
    }
    return {
      ...config,
      ...(subcommands.length ? { subcommands } : {}),
      ...(groups.length ? { subcommandGroups: groups } : {}),
    };
  }

  /** Each route as typed after the slash, such as `role temp create`. */
  public routePaths(): string[] {
    return this.routes.map((route) => this.pathOf(route));
  }

  private pathOf(route: CommandRoute): string {
    return [this.baseConfig.name, route.group, route.name].filter(Boolean).join(' ');
  }

  /**
   * Registers only the routes this bot offers: neither unavailable for its
   * configuration nor listed in `disabled_command_routes`. A disabled route
   * also refuses a stale registration; an unavailable one still answers.
   */
  public override applyBotConfig(botConfig: unknown): void {
    this.disabled = disabledRoutesOf(botConfig);
    this.setConfig(
      this.buildConfig(
        this.routes.filter(
          (route) =>
            !this.disabled.has(this.pathOf(route)) &&
            (route.isAvailable === undefined || route.isAvailable(botConfig)),
        ),
      ),
    );
  }

  private resolveRoute(
    interaction: ChatInputCommandInteraction | AutocompleteInteraction,
  ): CommandRoute | undefined {
    const group = interaction.options.getSubcommandGroup(false) ?? undefined;
    const name = interaction.options.getSubcommand(false);
    return this.routes.find((route) => route.group === group && route.name === name);
  }

  private resolve(
    interaction: ChatInputCommandInteraction | AutocompleteInteraction,
  ): CommandAction | undefined {
    const route = this.resolveRoute(interaction);
    return route && !this.disabled.has(this.pathOf(route)) ? route.action : undefined;
  }

  public override validateBotConfig(config: unknown): void {
    for (const action of new Set(this.routes.map((route) => route.action))) {
      action.validateBotConfig?.(config);
    }
  }

  public override async execute(
    interaction: ChatInputCommandInteraction,
    bot: BaseBot,
  ): Promise<void> {
    const route = this.resolveRoute(interaction);
    if (route && this.disabled.has(this.pathOf(route))) {
      await replyTranslated(interaction, bot.translator, 'errors:command.route_disabled', {
        name: this.pathOf(route),
      });
      return;
    }
    const action = route?.action;
    if (!action) {
      await replyTranslated(interaction, bot.translator, 'errors:command.not_found', {
        name: this.config.name,
      });
      return;
    }
    await action.execute(interaction, bot);
  }
}
