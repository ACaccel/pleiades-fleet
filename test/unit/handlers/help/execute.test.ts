import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ComponentType, MessageFlags } from 'discord.js';

import { createDefaultTranslator, type Translator } from '../../../../src/core/i18n';
import type { Command } from '../../../../src/handlers/commands/command';
import Help from '../../../../src/handlers/commands/help';
import Thread from '../../../../src/handlers/commands/thread';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import {
  buildAutocompleteInteraction,
  buildChatInputInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { expectV2Edit } from '../../../helpers/v2-edit';
import { ofType, texts } from '../../../helpers/v2-message';

let translator: Translator;

beforeAll(async () => {
  translator = await createDefaultTranslator({
    localesDir: 'src/i18n/locales',
    fallbackLocale: 'en',
  });
});

interface Fixture {
  readonly requested?: string;
  readonly isAdmin?: boolean;
  /** Rejects the first `editReply`, as a Discord outage on the response would. */
  readonly failFirstEdit?: boolean;
}

const fixture = ({ requested, isAdmin = false, failFirstEdit = false }: Fixture = {}) => {
  const handler = new Help();
  const commandHandlers = new Map<string, Command>([
    ['help', handler],
    ['thread', new Thread()],
  ]);
  const admin = vi.fn(() => isAdmin);
  const sink = newInteractionSink();
  const interaction = buildChatInputInteraction({
    userId: 'member-1',
    guildId: null,
    options: requested === undefined ? {} : { command: requested },
    sink,
  });
  Object.assign(interaction, {
    client: {
      user: {
        username: 'Test Bot',
        displayAvatarURL: () => 'https://example.com/avatar.png',
      },
    },
  });
  // Every attempt is kept, including the one the "outage" swallows.
  const attempted: unknown[] = [];
  const deliver = interaction.editReply.bind(interaction);
  Object.assign(interaction, {
    editReply: async (payload: unknown) => {
      attempted.push(payload);
      if (failFirstEdit && attempted.length === 1) throw new Error('Discord request failed');
      return deliver(payload as Parameters<typeof deliver>[0]);
    },
  });
  const { bot } = buildFakeBot({
    commandHandlers,
    translator,
    helpMessage: 'Personality introduction',
    isAdmin: admin,
  });
  return { handler, bot, interaction, commandHandlers, admin, sink, attempted };
};

const shown = (reply: Parameters<typeof expectV2Edit>[0] | undefined) => expectV2Edit(reply ?? {});

const menuOf = (reply: Parameters<typeof expectV2Edit>[0] | undefined) =>
  ofType(shown(reply), ComponentType.StringSelect)[0] as unknown as
    | { custom_id: string; options: { value: string }[] }
    | undefined;

describe('/help execute', () => {
  it('privately sends the overview and category menu in a DM', async () => {
    const { handler, bot, interaction, admin, sink } = fixture();

    await handler.execute(interaction, bot);

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(admin).toHaveBeenCalledWith('member-1');
    expect(sink.editReplies).toHaveLength(1);
    const reply = sink.editReplies[0];
    const text = texts(shown(reply)).join('\n');
    expect(text).toContain('## Test Bot · Command Help');
    expect(ofType(shown(reply), ComponentType.Thumbnail)[0]?.media?.url).toBe(
      'https://example.com/avatar.png',
    );
    expect(text).toContain('Personality introduction');
    expect(text).toContain('`/thread`');
    const menu = menuOf(reply);
    expect(menu).toMatchObject({ custom_id: 'help_category' });
    expect(menu?.options.map((option) => option.value)).toEqual([
      'overview',
      'community',
      'utility',
    ]);
  });

  it.each([false, true])(
    'filters privileged detail paths with admin status %s',
    async (isAdmin) => {
      const { handler, bot, interaction, sink } = fixture({ requested: '/thread', isAdmin });

      await handler.execute(interaction, bot);

      expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
      const reply = sink.editReplies[0];
      const text = texts(shown(reply)).join('\n');
      expect(text).toContain('## /thread');
      expect(text).toContain('`users` (required)');
      expect(text.includes('**/thread manager add**')).toBe(isAdmin);
      if (isAdmin) expect(text).toContain('Bot admins only');
      // A direct lookup returns to the overview.
      expect(JSON.stringify(shown(reply))).toContain('help_page|overview');
    },
  );

  it('explains an unknown command without rendering another command', async () => {
    const { handler, bot, interaction, sink } = fixture({ requested: 'missing' });

    await handler.execute(interaction, bot);

    expect(sink.editReplies).toEqual([{ content: 'No command named "missing".' }]);
  });

  it('omits the menu when no commands are loaded', async () => {
    const { handler, bot, interaction, commandHandlers, sink } = fixture();
    commandHandlers.clear();

    await handler.execute(interaction, bot);

    const reply = sink.editReplies[0];
    expect(menuOf(reply)).toBeUndefined();
    expect(texts(shown(reply)).join('\n')).toContain(
      'No commands in this category are available to you.',
    );
  });

  it('reports a failed response through the private error reply', async () => {
    const { handler, bot, interaction, sink, attempted } = fixture({ failFirstEdit: true });

    await handler.execute(interaction, bot);

    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(attempted).toHaveLength(2);
    expect(sink.editReplies).toHaveLength(1);
    expect(sink.editReplies[0]?.content).toMatch(
      /^Could not get the command list\. \(error code: [0-9a-z]{6}\)$/,
    );
  });
});

describe('/help autocomplete', () => {
  it('suggests loaded slash commands case-insensitively and excludes context menus', async () => {
    const { handler, bot, commandHandlers } = fixture();
    commandHandlers.set('thread_context', {
      config: { name: 'thread_context', type: 2 },
    } as unknown as Command);
    const interaction = buildAutocompleteInteraction({ focused: 'THR' });

    await expect(handler.autocomplete(interaction, bot)).resolves.toEqual([
      { name: '/thread', value: 'thread' },
    ]);
  });

  it('returns no suggestions for an unmatched query', async () => {
    const { handler, bot } = fixture();
    const interaction = buildAutocompleteInteraction({ focused: 'missing' });

    await expect(handler.autocomplete(interaction, bot)).resolves.toEqual([]);
  });
});
