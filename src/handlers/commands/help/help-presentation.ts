/** Pure labels and descriptions for the `/help` views. */
import type { Translator } from '../../../core/i18n';
import type { Command } from '../command';
import type { HelpPath } from './help-model';

type T = (key: string, params?: Record<string, string | number>) => string;

export const translate =
  (translator: Translator | undefined): T =>
  (key, params) =>
    translator?.t(key, params) ?? '';

export const truncate = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

export const isMenu = (command: Command): boolean => command.config.type !== undefined;

export const displayName = (command: Command, t: T): string =>
  isMenu(command) ? t(`commands:${command.config.name}.name`) : `/${command.config.name}`;

export const summary = (command: Command, t: T): string =>
  isMenu(command)
    ? t('replies:help.context_menu')
    : t(`commands:${command.config.name}.description`);

export const pathLabel = (path: HelpPath, t: T): string =>
  path.label.startsWith('/') ? path.label : t(path.label);
