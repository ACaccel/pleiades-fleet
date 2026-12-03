import { describe, expect, it, vi } from 'vitest';
import type { ChatInputCommandInteraction } from 'discord.js';
import {
  ThreadManagementError,
  threadManagementFailure,
} from '../../../src/handlers/thread-shared/management-common';
import { buildFakeBot, echoTranslatorWithParams } from '../../fixtures/discord/bot-fake';

describe('threadManagementFailure', () => {
  it('translates a refusal with its interpolation params and never pings', async () => {
    const editReply = vi.fn().mockResolvedValue(undefined);
    const { bot } = buildFakeBot({ translator: echoTranslatorWithParams() });
    await threadManagementFailure(
      { editReply } as unknown as ChatInputCommandInteraction,
      bot,
      new ThreadManagementError('claim_too_many_managers', { max: 25 }),
    );
    expect(editReply).toHaveBeenCalledWith({
      content: 'replies:thread_moderation.claim_too_many_managers:{"max":25}',
      allowedMentions: { parse: [] },
    });
  });
});
