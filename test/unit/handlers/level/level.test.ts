import { InteractionContextType } from 'discord.js';
import { describe, expect, it } from 'vitest';
import Level from '../../../../src/handlers/commands/level';
import { localizeCommandConfig } from '../../../../src/handlers/commands/command';
import { buildCommandJsonBody } from '../../../../src/handlers/commands/command-builder';
import { chatInputBody } from '../../../helpers/command-body';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';

describe('/level', () => {
  it('registers detail and sync as guild-only subcommands without a permission default', () => {
    const { bot } = buildFakeBot();
    const body = chatInputBody(
      buildCommandJsonBody(localizeCommandConfig(new Level().config, bot.translator)),
    );
    expect(body.contexts).toEqual([InteractionContextType.Guild]);
    expect(body.default_member_permissions ?? null).toBeNull();
    expect(body.options?.map(({ name }) => name)).toEqual(['detail', 'sync']);
  });

  it('offers /level sync only where level roles are configured', () => {
    const syncRoute = (config: unknown): boolean => {
      const command = new Level();
      command.applyBotConfig(config);
      return command.config.subcommands?.some((entry) => entry.name === 'sync') === true;
    };
    expect(syncRoute({ level_roles: { level_5: '100000000000000001' } })).toBe(true);
    expect(syncRoute({})).toBe(false);
    expect(syncRoute({ level_roles: { level_5: 'Veteran' } })).toBe(false);
  });
});
