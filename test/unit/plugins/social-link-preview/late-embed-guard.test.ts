/**
 * Unit tests for {@link LateEmbedGuard}: a watched original left showing an
 * auto-embed after suppression is suppressed again, while unwatched messages,
 * updates that leave no embed showing, expired watches and repeated attempts
 * are left alone.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  DiscordAPIError,
  MessageFlags,
  MessageFlagsBitField,
  RESTJSONErrorCodes,
  type Message,
} from 'discord.js';

import { LateEmbedGuard } from '../../../../src/plugins/social-link-preview/internal/late-embed-guard';
import { createFakeClock } from '../../../../src/core/time';
import { buildMessage } from '../../../fixtures/discord/message-builder';
import { spyLogger } from '../../../fixtures/runtime';

const unknownMessage = (): DiscordAPIError =>
  new DiscordAPIError(
    { message: 'Unknown Message', code: RESTJSONErrorCodes.UnknownMessage },
    RESTJSONErrorCodes.UnknownMessage,
    404,
    'PATCH',
    'https://discord.test/channels/c1/messages/m1',
    {},
  );

const snapshot = (
  embeds: number,
  suppressEmbeds = vi.fn(async () => undefined),
  suppressed = false,
): Message =>
  buildMessage({
    id: 'm1',
    guildId: 'g1',
    channelId: 'c1',
    embeds: Array.from({ length: embeds }, () => ({})),
    flags: new MessageFlagsBitField(suppressed ? MessageFlags.SuppressEmbeds : 0),
    suppressEmbeds,
  });

const setup = () => {
  const clock = createFakeClock(1_000_000);
  const logger = spyLogger();
  return { clock, logger, guard: new LateEmbedGuard({ clock, logger }) };
};

describe('LateEmbedGuard', () => {
  it('suppresses a watched message again when its auto-embed arrives', async () => {
    const { guard } = setup();
    const after = snapshot(1);
    guard.watch('m1');

    await guard.handleUpdate(after);

    expect(after.suppressEmbeds).toHaveBeenCalledWith(true);
  });

  it('suppresses again when a late unfurl clears the flag without adding embeds', async () => {
    // The embed was cached before suppression, so the count does not grow.
    const { guard, logger } = setup();
    guard.watch('m1');
    const after = snapshot(1);

    await guard.handleUpdate(after);

    expect(after.suppressEmbeds).toHaveBeenCalledWith(true);
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it('ignores messages it is not watching', async () => {
    const { guard } = setup();
    const after = snapshot(1);

    await guard.handleUpdate(after);

    expect(after.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('ignores updates that leave no embed showing, such as the suppression itself', async () => {
    const { guard } = setup();
    guard.watch('m1');
    const flagged = snapshot(1, undefined, true);
    const removed = snapshot(0);

    await guard.handleUpdate(flagged);
    await guard.handleUpdate(removed);

    expect(flagged.suppressEmbeds).not.toHaveBeenCalled();
    expect(removed.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('stops watching once the watch expires', async () => {
    const { guard, clock } = setup();
    guard.watch('m1');
    clock.advance(60 * 1000);
    const after = snapshot(1);

    await guard.handleUpdate(after);

    expect(after.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('stops watching a message it was told to forget', async () => {
    const { guard } = setup();
    guard.watch('m1');
    guard.forget('m1');
    const after = snapshot(1);

    await guard.handleUpdate(after);

    expect(after.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('caps the attempts per message', async () => {
    const { guard } = setup();
    guard.watch('m1');
    const suppress = vi.fn(async () => undefined);

    for (let i = 0; i < 5; i += 1) await guard.handleUpdate(snapshot(1, suppress));

    expect(suppress).toHaveBeenCalledTimes(3);
  });

  it('treats a deleted message as done without logging an error', async () => {
    const { guard, logger } = setup();
    guard.watch('m1');
    const suppress = vi.fn(async () => {
      throw unknownMessage();
    });

    await guard.handleUpdate(snapshot(1, suppress));
    await guard.handleUpdate(snapshot(1, suppress));

    expect(suppress).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs any other failure and stops watching', async () => {
    const { guard, logger } = setup();
    guard.watch('m1');
    const suppress = vi.fn(async () => {
      throw new Error('missing access');
    });

    await guard.handleUpdate(snapshot(1, suppress));
    await guard.handleUpdate(snapshot(1, suppress));

    expect(suppress).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
