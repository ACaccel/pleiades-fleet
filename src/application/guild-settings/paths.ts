import type { GuildSettings } from '../../core/guild-settings';

/** The value at a dotted `changedSettingsPaths` path, or `undefined` when absent. */
export const readSettingsPath = (settings: GuildSettings, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object'
          ? (value as Record<string, unknown>)[key]
          : undefined,
      settings,
    );

/** Replace the value at a dotted path of a mutable settings copy with a deep copy of `value`. */
export const writeSettingsPath = (settings: GuildSettings, path: string, value: unknown): void => {
  const keys = path.split('.');
  const last = keys.pop();
  let target: unknown = settings;
  for (const key of keys) {
    target =
      target !== null && typeof target === 'object'
        ? (target as Record<string, unknown>)[key]
        : undefined;
  }
  if (last === undefined || target === null || typeof target !== 'object')
    throw new TypeError(`Unknown settings path: ${path}`);
  (target as Record<string, unknown>)[last] = structuredClone(value);
};

/** Whether two dotted paths name the same field or one contains the other. */
export const settingsPathsOverlap = (left: string, right: string): boolean =>
  left === right || left.startsWith(`${right}.`) || right.startsWith(`${left}.`);
