import { beforeAll, describe, expect, it } from 'vitest';
import { MessageFlags } from 'discord.js';

import { createDefaultTranslator, type Translator } from '../../../../src/core/i18n';
import type { Command } from '../../../../src/handlers/commands/command';
import Thread from '../../../../src/handlers/commands/thread';
import HelpPage from '../../../../src/handlers/buttons/help_page';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import { expectV2Edit } from '../../../helpers/v2-edit';
import { texts } from '../../../helpers/v2-message';

let translator: Translator;

beforeAll(async () => {
  translator = await createDefaultTranslator({
    localesDir: 'src/i18n/locales',
    fallbackLocale: 'en',
  });
});

const fixture = (customId: string, isAdmin = false, updateError?: Error) => {
  const sink = newInteractionSink();
  const interaction = buildButtonInteraction({
    customId,
    userId: 'member-1',
    guildId: null,
    sink,
    ...(updateError === undefined ? {} : { updateError }),
  });
  Object.assign(interaction, {
    client: { user: { username: 'Test Bot', displayAvatarURL: () => 'https://example.com/a.png' } },
  });
  const { bot } = buildFakeBot({
    commandHandlers: new Map<string, Command>([['thread', new Thread()]]),
    translator,
    helpMessage: 'Personality introduction',
    isAdmin: () => isAdmin,
  });
  return { handler: new HelpPage(), bot, interaction, sink };
};

const updated = (sink: ReturnType<typeof newInteractionSink>) =>
  texts(expectV2Edit(sink.updates[0] ?? {})).join('\n');

describe('help_page button', () => {
  it('opens a command detail page with a way back to its category page', async () => {
    const { handler, bot, interaction, sink } = fixture('help_page|cmd|thread|moderation|0');

    await handler.execute(interaction, bot);

    expect(updated(sink)).toContain('## /thread');
    expect(JSON.stringify(sink.updates[0]?.components)).toContain('help_page|cat|moderation|0');
  });

  it('returns to the overview', async () => {
    const { handler, bot, interaction, sink } = fixture('help_page|overview');

    await handler.execute(interaction, bot);

    expect(updated(sink)).toContain('Personality introduction');
    expect(sink.updates[0]).toMatchObject({ content: '', embeds: [] });
  });

  it('turns a category page in place', async () => {
    const { handler, bot, interaction, sink } = fixture('help_page|cat|moderation|5');

    await handler.execute(interaction, bot);

    expect(updated(sink)).toContain('**/thread**');
  });

  it('rechecks admin status on every press', async () => {
    const member = fixture('help_page|cmd|thread|moderation|0', false);
    const admin = fixture('help_page|cmd|thread|moderation|0', true);

    await member.handler.execute(member.interaction, member.bot);
    await admin.handler.execute(admin.interaction, admin.bot);

    expect(updated(member.sink)).not.toContain('/thread manager add');
    expect(updated(admin.sink)).toContain('/thread manager add');
  });

  it('answers a stale or unknown target privately without touching the message', async () => {
    const stale = fixture('help_page|cat|nope|0');
    const gone = fixture('help_page|cmd|removed|moderation|0');

    await stale.handler.execute(stale.interaction, stale.bot);
    await gone.handler.execute(gone.interaction, gone.bot);

    expect(stale.sink.updates).toEqual([]);
    expect(stale.sink.replies[0]).toMatchObject({ flags: MessageFlags.Ephemeral });
    expect(gone.sink.updates).toEqual([]);
    expect(gone.sink.replies[0]?.content).toBe('No command named "removed".');
  });

  it('reports a failed update as a private follow-up, never as content on the V2 message', async () => {
    const { handler, bot, interaction, sink } = fixture(
      'help_page|overview',
      false,
      new Error('Discord request failed'),
    );

    await handler.execute(interaction, bot);

    expect(sink.updates).toEqual([]);
    const reply = [...sink.replies, ...sink.followUps, ...sink.editReplies].at(-1);
    expect(reply?.content).toMatch(/^Could not get the command list\./);
  });
});
