/**
 * `/ai settings <provider>`: opens the settings form only for a whitelisted
 * member and only with models the provider can actually serve. Every refusal
 * is private and names the reason.
 */
import { MessageFlags, ModalBuilder } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import AiSettings from '../../../../src/handlers/commands/ai/actions/settings';
import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { echoTranslator } from '../../../fixtures/runtime';

const GUILD_ID = 'g-1';

const stored = {
  provider: 'openai',
  model: 'gpt-5-nano',
  temperature: 0.7,
  system_prompt: '',
  web_search: false,
};

interface RunInput {
  readonly userId?: string;
  readonly guildId?: string | null;
  readonly doc?: typeof stored | undefined;
  readonly findFails?: boolean;
  readonly db?: boolean;
  readonly config?: unknown;
  readonly cached?: readonly string[];
  readonly provider?: string;
}

const run = async (input: RunInput = {}) => {
  const catalog = {
    list: vi.fn(() => input.cached ?? ['gpt-5-nano', 'gpt-5']),
    listLive: vi.fn(async () => []),
  };
  // The modal builder rejects titles over 45 characters, so the stub answers
  // with the key's last segment; `t` records the full key and params.
  const t = vi.fn((key: string, _params?: unknown) => key.split('.').pop() ?? key);
  const { bot, logger } = buildFakeBot({
    translator: { ...echoTranslator(), t },
    isAdmin: (id: string) => id === 'admin',
    getRepos: (id: string) =>
      id === GUILD_ID && input.db !== false
        ? {
            userApiSetting: {
              findByUserId: async () =>
                input.findFails === true
                  ? err(databaseErrorFrom(new Error('boom'), { operation: 'test' }))
                  : ok('doc' in input ? input.doc : stored),
            },
          }
        : undefined,
    connectionManager: undefined,
    config: input.config ?? {},
    modelCatalog: catalog,
  });
  const sink = newInteractionSink();
  await new AiSettings().execute(
    buildChatInputInteraction({
      commandName: 'ai',
      userId: input.userId ?? 'member',
      ...(input.guildId === undefined ? {} : { guildId: input.guildId }),
      options: { provider: input.provider ?? 'openai' },
      sink,
    }),
    bot,
  );
  return { sink, logger, catalog, t };
};

const restricted = (allowed: Record<string, string[]>) => ({
  ai: {
    models: { default: { provider: 'openai', model: 'gpt-5-nano' }, allowed },
  },
});

describe('/ai settings', () => {
  it('opens the settings form for the chosen provider', async () => {
    const { sink } = await run();

    expect(sink.replies).toEqual([]);
    expect(sink.modals).toHaveLength(1);
    const modal = sink.modals[0] as ModalBuilder;
    expect(modal).toBeInstanceOf(ModalBuilder);
    expect(modal.toJSON().custom_id).toBe('ai_settings|openai');
  });

  it('refuses privately outside a server without touching the database', async () => {
    const { sink, t } = await run({ guildId: null });

    expect(sink.modals).toEqual([]);
    expect(t).toHaveBeenCalledWith('errors:command.guild_only', undefined);
    expect(sink.replies).toEqual([{ content: 'guild_only', flags: MessageFlags.Ephemeral }]);
  });

  it('refuses privately when the settings lookup fails, and logs the cause', async () => {
    const { sink, logger, t } = await run({ findFails: true });

    expect(sink.modals).toEqual([]);
    expect(t).toHaveBeenCalledWith('errors:db.operation_failed', undefined);
    expect(sink.replies).toEqual([{ content: 'operation_failed', flags: MessageFlags.Ephemeral }]);
    expect(logger.error).toHaveBeenCalled();
  });

  it('tells a member without an AI whitelist entry that they are not whitelisted', async () => {
    const { sink, t } = await run({ doc: undefined });

    expect(sink.modals).toEqual([]);
    expect(t).toHaveBeenCalledWith('errors:ai.not_whitelisted', { provider: 'openai' });
    expect(sink.replies).toEqual([{ content: 'not_whitelisted', flags: MessageFlags.Ephemeral }]);
  });

  it('says the model list is unavailable instead of showing an empty form', async () => {
    const { sink, t } = await run({ cached: [] });

    expect(sink.modals).toEqual([]);
    expect(t).toHaveBeenCalledWith('replies:ai_settings.model_list_unavailable', {
      provider: 'openai',
    });
    expect(sink.replies).toEqual([
      { content: 'model_list_unavailable', flags: MessageFlags.Ephemeral },
    ]);
  });

  it('refuses a provider the allowlist leaves out', async () => {
    const { sink, catalog, t } = await run({
      config: restricted({ openai: ['gpt-5-nano'] }),
      provider: 'anthropic',
    });

    expect(sink.modals).toEqual([]);
    expect(t).toHaveBeenCalledWith('replies:ai_settings.provider_not_allowed', {
      provider: 'anthropic',
    });
    expect(sink.replies).toEqual([
      { content: 'provider_not_allowed', flags: MessageFlags.Ephemeral },
    ]);
    expect(catalog.list).not.toHaveBeenCalled();
  });

  it('offers a member only the allowlisted models, not the live catalog', async () => {
    const { sink, catalog } = await run({ config: restricted({ openai: ['gpt-5-nano'] }) });

    expect(catalog.list).not.toHaveBeenCalled();
    const modal = sink.modals[0] as ModalBuilder;
    expect(JSON.stringify(modal.toJSON())).toContain('gpt-5-nano');
    expect(JSON.stringify(modal.toJSON())).not.toContain('"gpt-5"');
  });

  it('lets a bot admin pick from every live model despite the allowlist', async () => {
    const { sink, catalog } = await run({
      userId: 'admin',
      config: restricted({ openai: ['gpt-5-nano'] }),
      provider: 'anthropic',
      cached: ['claude-haiku-5-5'],
    });

    expect(catalog.list).toHaveBeenCalledWith('anthropic');
    expect(sink.replies).toEqual([]);
    expect((sink.modals[0] as ModalBuilder).toJSON().custom_id).toBe('ai_settings|anthropic');
  });
});
