/**
 * The routes `config.json` turns off with `disabled_command_routes`, as
 * space-separated paths (`fun gay`, `role temp create`). The composed config
 * schema has already checked that each names a route of a listed command.
 */
export const disabledRoutesOf = (botConfig: unknown): ReadonlySet<string> => {
  const entries =
    botConfig !== null && typeof botConfig === 'object' && 'disabled_command_routes' in botConfig
      ? botConfig.disabled_command_routes
      : undefined;
  return new Set(
    Array.isArray(entries) ? entries.filter((entry) => typeof entry === 'string') : [],
  );
};
