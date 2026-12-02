import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ComponentType, MessageFlags } from 'discord.js';

import { createDefaultTranslator, type Translator } from '../../../../src/core/i18n';
import type { Command } from '../../../../src/handlers/commands/command';
import Thread from '../../../../src/handlers/commands/thread';
import HelpCategory from '../../../../src/handlers/select-menus/help_category';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import {
  buildStringSelectInteraction,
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

const fixture = (values: string[] = ['community'], isAdmin = false) => {
  const admin = vi.fn(() => isAdmin);
  const sink = newInteractionSink();
  const interaction = buildStringSelectInteraction({
    customId: 'help_category',
    values,
    userId: 'member-1',
    sink,
  });
  const { bot } = buildFakeBot({
    commandHandlers: new Map<string, Command>([
      ['thread', new Thread()],
      [
        'staff',
        {
          config: {
            name: 'staff',
            category: 'community',
            subcommands: [{ name: 'run', adminOnly: true }],
          },
        } as unknown as Command,
      ],
    ]),
    translator,
    helpMessage: 'Personality introduction',
    isAdmin: admin,
  });
  return { handler: new HelpCategory(), bot, interaction, admin, sink };
};

/** The text the select menu swapped in, as the member reads it. */
const shownText = (update: Parameters<typeof expectV2Edit>[0] | undefined): string =>
  texts(expectV2Edit(update ?? {})).join('\n');

describe('/help category menu', () => {
  it('updates the category with public executable paths for a member', async () => {
    const { handler, bot, interaction, admin, sink } = fixture();

    await handler.execute(interaction, bot);

    expect(sink.updates).toHaveLength(1);
    expect(admin).toHaveBeenCalledWith('member-1');
    const text = shownText(sink.updates[0]);
    expect(text).toContain('Community');
    expect(text).toContain('**/thread**');
  });

  it('converts a legacy overview by clearing its content and embeds', async () => {
    const { handler, bot, interaction, sink } = fixture();

    await handler.execute(interaction, bot);

    expect(sink.updates[0]).toMatchObject({ content: '', embeds: [] });
    expect(sink.updates[0]?.flags).toBe(MessageFlags.IsComponentsV2);
    expect(sink.updates[0]?.allowedMentions).toEqual({ parse: [] });
  });

  it('rechecks admin status on each selection after permissions change', async () => {
    const { handler, bot, interaction, admin, sink } = fixture(['community'], true);

    await handler.execute(interaction, bot);
    admin.mockReturnValue(false);
    await handler.execute(interaction, bot);

    expect(admin).toHaveBeenNthCalledWith(1, 'member-1');
    expect(admin).toHaveBeenNthCalledWith(2, 'member-1');
    expect(shownText(sink.updates[0])).toContain('**/staff**');
    expect(shownText(sink.updates[1])).not.toContain('**/staff**');
  });

  it('returns to the overview with its category menu', async () => {
    const { handler, bot, interaction, admin, sink } = fixture(['overview']);

    await handler.execute(interaction, bot);

    expect(admin).toHaveBeenCalledWith('member-1');
    const text = shownText(sink.updates[0]);
    expect(text).toContain('## Test Bot · Command Help');
    expect(text).toContain('Personality introduction');
    const menu = ofType(expectV2Edit(sink.updates[0] ?? {}), ComponentType.StringSelect)[0] as
      | { options: { value: string }[] }
      | undefined;
    expect(menu?.options.map((option) => option.value)).toEqual(['overview', 'community']);
  });

  it('shows an empty-state message for a valid category with no loaded commands', async () => {
    const { handler, bot, interaction, sink } = fixture(['fun']);

    await handler.execute(interaction, bot);

    expect(shownText(sink.updates[0])).toContain(
      'No commands in this category are available to you.',
    );
  });

  it.each([{ values: ['invalid'] }, { values: [] }])(
    'ignores an invalid or absent category $values',
    async ({ values }) => {
      const { handler, bot, interaction, admin, sink } = fixture(values);

      await handler.execute(interaction, bot);

      expect(admin).not.toHaveBeenCalled();
      expect(sink.updates).toEqual([]);
    },
  );
});
