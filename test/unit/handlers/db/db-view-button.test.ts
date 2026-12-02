/**
 * Pins the `/db list` Details button: only the admin who owns the panel may
 * open a row, the custom ID must name a row index, and the document opens in
 * a new private reply rather than replacing the panel.
 */
import { MessageFlags } from 'discord.js';
import { describe, expect, it } from 'vitest';

import { DbInspectError } from '../../../../src/core/errors';
import db_view from '../../../../src/handlers/buttons/db_view';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';
import {
  buildButtonInteraction,
  newInteractionSink,
} from '../../../fixtures/discord/interaction-builder';
import {
  ADMIN_ID,
  GUILD_ID,
  documentView,
  fakeService,
  markedTranslator,
  replyText,
  withClient,
} from './fixtures';

const EXPIRED = {
  content: '[replies:db_inspect.session_expired]',
  flags: MessageFlags.Ephemeral,
};

const setup = (run: { customId?: string; userId?: string; withService?: boolean } = {}) => {
  const sink = newInteractionSink();
  const { service, mocks } = fakeService();
  const { bot, logger } = buildFakeBot({
    translator: markedTranslator(),
    isAdmin: (id: string) => id === ADMIN_ID,
    ...(run.withService === false ? {} : { dbInspectService: service }),
  });
  const interaction = withClient(
    buildButtonInteraction({
      customId: run.customId ?? 'db_view|tok1|3',
      userId: run.userId ?? ADMIN_ID,
      sink,
    }),
    { [GUILD_ID]: 'Guild One' },
  );
  return { sink, mocks, logger, execute: () => new db_view().execute(interaction, bot) };
};

describe('db_view button', () => {
  it('refuses a non-admin privately without deferring', async () => {
    const { sink, mocks, execute } = setup({ userId: 'someone-else' });

    await execute();

    expect(sink.replies).toEqual([EXPIRED]);
    expect(sink.defers).toEqual([]);
    expect(mocks['documentAt']).not.toHaveBeenCalled();
  });

  it('refuses when the service is not published', async () => {
    const { sink, execute } = setup({ withService: false });

    await execute();

    expect(sink.replies).toEqual([EXPIRED]);
    expect(sink.defers).toEqual([]);
  });

  it.each([
    'db_view',
    'db_view|tok1',
    'db_view|bad token|1',
    'db_view|tok1|abc',
    'db_view|tok1|100',
    'db_page|tok1|1',
  ])('refuses the undecodable id %j', async (customId) => {
    const { sink, mocks, execute } = setup({ customId });

    await execute();

    expect(sink.replies).toEqual([EXPIRED]);
    expect(mocks['assertSession']).not.toHaveBeenCalled();
  });

  it('refuses another admin before deferring', async () => {
    const { sink, mocks, execute } = setup();
    mocks['assertSession']?.mockImplementation(() => {
      throw new DbInspectError('DB_INSPECT_NOT_INVOKER');
    });

    await execute();

    expect(sink.replies).toEqual([
      { content: '[replies:db_inspect.not_invoker]', flags: MessageFlags.Ephemeral },
    ]);
    expect(sink.defers).toEqual([]);
    expect(mocks['documentAt']).not.toHaveBeenCalled();
  });

  it('defers ephemerally, then shows the chosen row as a document', async () => {
    const { sink, mocks, execute } = setup();
    mocks['documentAt']?.mockResolvedValue(documentView());

    await execute();

    expect(mocks['assertSession']).toHaveBeenCalledWith('tok1', ADMIN_ID);
    expect(mocks['documentAt']).toHaveBeenCalledWith('tok1', 3, ADMIN_ID);
    expect(sink.defers).toEqual([{ flags: MessageFlags.Ephemeral }]);
    expect(sink.replies).toEqual([]);
    expect(sink.editReplies).toHaveLength(1);
    const [edit] = sink.editReplies;
    expect(edit).toMatchObject({
      content: '',
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    expect(replyText(edit)).toContain('bugtickets');
    expect(replyText(edit)).toContain('-# Guild One (100000000000000001)');
  });

  it('replaces the deferred reply with the error when the row cannot be loaded', async () => {
    const { sink, mocks, logger, execute } = setup();
    mocks['documentAt']?.mockRejectedValue(new DbInspectError('DB_INSPECT_SESSION_EXPIRED'));

    await execute();

    expect(sink.defers).toHaveLength(1);
    expect(sink.editReplies).toEqual([{ content: '[replies:db_inspect.session_expired]' }]);
    expect(sink.followUps).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs an unexpected failure and shows a trace ID', async () => {
    const { sink, mocks, logger, execute } = setup();
    mocks['documentAt']?.mockRejectedValue(new Error('timeout'));

    await execute();

    expect(sink.editReplies[0]?.content).toContain('replies:db_inspect.failed');
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
