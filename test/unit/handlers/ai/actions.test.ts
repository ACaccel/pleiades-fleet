/**
 * `/ai status`, `/ai whitelist add` and `/ai whitelist remove` against an
 * in-memory settings store. Every reply is private; the whitelist edits
 * change the store only for an admin and only when the state differs.
 * (The non-admin refusal of the whitelist edits is pinned by
 * `grouped-ai-thread-traffic.test.ts`.)
 */
import { ComponentType, MessageFlags } from 'discord.js';
import { describe, expect, it } from 'vitest';

import AiStatus from '../../../../src/handlers/commands/ai/actions/status';
import AiWhitelistAdd from '../../../../src/handlers/commands/ai/actions/whitelist-add';
import AiWhitelistRemove from '../../../../src/handlers/commands/ai/actions/whitelist-remove';
import { err, ok } from '../../../../src/core/result';
import { DEFAULT_MODELS } from '../../../../src/infra/llm';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { buildFakeBot, echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import {
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { expectV2Payload, ofType, texts, topLevel } from '../../../fixtures/discord/v2-card';

const GUILD_ID = 'g-1';

interface StoredSetting {
  readonly provider: string;
  readonly model: string;
  readonly temperature: number;
  readonly system_prompt: string;
  readonly web_search: boolean;
}

const setting = (overrides: Partial<StoredSetting> = {}): StoredSetting => ({
  provider: 'openai',
  model: 'gpt-5-nano',
  temperature: 0.7,
  system_prompt: 'Be brief.',
  web_search: false,
  ...overrides,
});

type Failure = 'find' | 'create' | 'delete';

interface RunInput {
  readonly userId?: string;
  readonly stored?: Readonly<Record<string, StoredSetting>>;
  readonly fail?: Failure;
  readonly db?: boolean;
  readonly config?: unknown;
  readonly resolvedXaiModel?: string;
}

const run = async (
  Action: typeof AiStatus | typeof AiWhitelistAdd | typeof AiWhitelistRemove,
  input: RunInput = {},
) => {
  const store = new Map(Object.entries(input.stored ?? {}));
  const failure = () => err(databaseErrorFrom(new Error('boom'), { operation: 'test' }));
  const userApiSetting = {
    findByUserId: async (id: string) => (input.fail === 'find' ? failure() : ok(store.get(id))),
    create: async (id: string, defaults: StoredSetting) => {
      if (input.fail === 'create') return failure();
      store.set(id, defaults);
      return ok(defaults);
    },
    deleteByUserId: async (id: string) =>
      input.fail === 'delete' ? failure() : ok(store.delete(id)),
  };
  const { bot } = buildFakeBot({
    translator: echoTranslatorWithParams(),
    isAdmin: (id: string) => id === 'admin',
    getRepos: (id: string) =>
      id === GUILD_ID && input.db !== false ? { userApiSetting } : undefined,
    connectionManager: undefined,
    config: input.config ?? {},
    ...(input.resolvedXaiModel === undefined
      ? {}
      : { defaultModelResolver: { current: () => input.resolvedXaiModel } }),
  });
  const sink = newInteractionSink();
  await new Action().execute(
    buildChatInputInteraction({
      commandName: 'ai',
      userId: input.userId ?? 'admin',
      users: { user: { id: 'target', displayName: 'Target' } },
      sink,
    }),
    bot,
  );
  expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
  const edit = sink.editReplies[0];
  return {
    store,
    edit,
    content: edit?.content ?? '',
    text: edit?.components === undefined ? '' : texts(topLevel(edit)).join('\n'),
  };
};

describe('/ai status', () => {
  it("shows the member's own settings in one V2 container", async () => {
    const { edit, text } = await run(AiStatus, {
      userId: 'member',
      stored: { member: setting({ web_search: true }) },
    });

    expect(edit).toMatchObject({
      content: '',
      embeds: [],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expectV2Payload({ ...edit, content: undefined, embeds: undefined });
    expect(text.split('\n')).toEqual([
      '## replies:ai_status.title',
      '**Provider:** `openai`',
      '**Model:** `gpt-5-nano`',
      '**Temperature:** `0.7`',
      '-# replies:ai_status.temperature_ignored',
      'replies:ai_status.web_search_status:{"value":"replies:ai_settings.toggle_on"}',
      '**System Prompt:**',
      '```',
      'Be brief.',
      '```',
    ]);
  });

  it('says when no system prompt is set', async () => {
    const { text } = await run(AiStatus, {
      userId: 'member',
      stored: { member: setting({ system_prompt: '' }) },
    });

    expect(text).toContain('replies:ai_settings.toggle_off');
    expect(text).toContain('**System Prompt:**\nreplies:ai_status.system_prompt_not_set');
  });

  it('previews a long system prompt with a button for the full text', async () => {
    const prompt = 'p'.repeat(1600);
    const { edit, text } = await run(AiStatus, {
      userId: 'member',
      stored: { member: setting({ system_prompt: prompt }) },
    });

    expect(text).toContain(`${'p'.repeat(1000)}…`);
    expect(text).not.toContain('p'.repeat(1001));
    expect(text).toContain(
      '-# replies:ai_status.system_prompt_truncated:{"shown":1000,"length":1600}',
    );
    const [button] = ofType(topLevel(edit!), ComponentType.Button);
    expect(button).toMatchObject({
      custom_id: 'ai_prompt|member',
      label: 'replies:ai_status.show_full_prompt',
    });
  });

  it('notes that a Claude model which rejects sampling parameters ignores temperature', async () => {
    const { text } = await run(AiStatus, {
      userId: 'member',
      stored: { member: setting({ provider: 'anthropic', model: 'claude-opus-5-5' }) },
    });

    expect(text).toContain('**Temperature:** `0.7`\n-# replies:ai_status.temperature_ignored');
  });

  it('notes the ignored temperature on Claude models that accepted it before', async () => {
    const { text } = await run(AiStatus, {
      userId: 'member',
      stored: { member: setting({ provider: 'anthropic', model: 'claude-sonnet-4-6' }) },
    });

    expect(text).toContain('replies:ai_status.temperature_ignored');
  });

  it('shows no temperature note for a model that applies it', async () => {
    const { text } = await run(AiStatus, {
      userId: 'member',
      stored: { member: setting({ provider: 'gemini', model: 'gemini-2.5-flash-lite' }) },
    });

    expect(text).not.toContain('temperature_ignored');
  });

  it('judges the temperature note by the fallback model that actually answers', async () => {
    const config = {
      ai: {
        models: {
          default: { provider: 'anthropic', model: 'claude-haiku-5-5' },
          allowed: { anthropic: ['claude-haiku-5-5'] },
        },
      },
    };
    const { text } = await run(AiStatus, {
      userId: 'member',
      config,
      stored: { member: setting() },
    });

    expect(text).toContain('replies:ai_status.temperature_ignored');
  });

  describe('with a model policy that no longer allows the stored model', () => {
    const config = {
      ai: {
        models: { default: { provider: 'xai', model: 'grok-a' }, allowed: { xai: ['grok-a'] } },
      },
    };
    const fallback = 'replies:ai_status.model_fallback:{"provider":"xai","model":"grok-a"}';

    it('tells a member which model their chats actually use', async () => {
      const { text } = await run(AiStatus, {
        userId: 'member',
        config,
        stored: { member: setting() },
      });

      expect(text).toContain(`**Model:** \`gpt-5-nano\`\n-# ${fallback}`);
    });

    it('leaves the notice out for an admin, whose choice is not restricted', async () => {
      const { text } = await run(AiStatus, { config, stored: { admin: setting() } });

      expect(text).not.toContain('model_fallback');
    });
  });

  it('tells a member who is not whitelisted', async () => {
    expect((await run(AiStatus, { userId: 'member' })).content).toBe('errors:ai.not_whitelisted');
  });

  it('turns a lookup failure into the trace-stamped failure reply', async () => {
    const { content } = await run(AiStatus, { fail: 'find' });

    expect(content).toMatch(/^replies:ai_status\.failed:\{"traceId":"[0-9a-z]{6}"\}$/);
  });

  it('answers a guild without a database', async () => {
    expect((await run(AiStatus, { db: false })).content).toBe('errors:db.not_found');
  });
});

describe('/ai whitelist add', () => {
  it('whitelists the target on the resolved xAI model', async () => {
    const { store, content } = await run(AiWhitelistAdd, { resolvedXaiModel: 'grok-cheapest' });

    expect(content).toBe('replies:ai_whitelist.added:{"user":"Target","provider":"xai"}');
    expect(store.get('target')).toEqual({
      provider: 'xai',
      model: 'grok-cheapest',
      temperature: 1,
      system_prompt: '',
      web_search: true,
    });
  });

  it('falls back to the static xAI default without a model resolver', async () => {
    const { store } = await run(AiWhitelistAdd);

    expect(store.get('target')?.model).toBe(DEFAULT_MODELS.xai);
  });

  it('keeps the existing settings of a member already on the list', async () => {
    const existing = setting();
    const { store, content } = await run(AiWhitelistAdd, { stored: { target: existing } });

    expect(content).toBe('replies:ai_whitelist.already_in:{"user":"Target"}');
    expect(store.get('target')).toBe(existing);
  });

  it.each(['find', 'create'] as const)(
    'turns a %s failure into the trace-stamped failure reply',
    async (fail) => {
      const { store, content } = await run(AiWhitelistAdd, { fail });

      expect(content).toMatch(/^replies:ai_whitelist\.failed:/);
      expect(store.size).toBe(0);
    },
  );

  it('answers a guild without a database', async () => {
    expect((await run(AiWhitelistAdd, { db: false })).content).toBe('errors:db.not_found');
  });
});

describe('/ai whitelist remove', () => {
  it('removes the target from the list', async () => {
    const { store, content } = await run(AiWhitelistRemove, { stored: { target: setting() } });

    expect(content).toBe('replies:ai_whitelist.removed:{"user":"Target"}');
    expect(store.has('target')).toBe(false);
  });

  it('says when the target was not on the list', async () => {
    const { content } = await run(AiWhitelistRemove);

    expect(content).toBe('replies:ai_whitelist.not_in:{"user":"Target"}');
  });

  it('turns a delete failure into the trace-stamped failure reply', async () => {
    const { store, content } = await run(AiWhitelistRemove, {
      fail: 'delete',
      stored: { target: setting() },
    });

    expect(content).toMatch(/^replies:ai_whitelist\.failed:/);
    expect(store.has('target')).toBe(true);
  });

  it('answers a guild without a database', async () => {
    expect((await run(AiWhitelistRemove, { db: false })).content).toBe('errors:db.not_found');
  });
});
