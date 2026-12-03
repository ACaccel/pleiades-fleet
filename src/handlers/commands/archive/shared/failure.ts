import type { ButtonInteraction, ChatInputCommandInteraction } from 'discord.js';
import { z } from 'zod';
import type { BaseBot } from '@bot';
import {
  ArchiveAccessError,
  ArchiveControlError,
  ArchiveInputError,
  DomainError,
} from '../../../../core/errors';
import { replyForError } from '../../../../infra/discord/reply-for-error';

/** Rejected access, input and control: answered, never logged as failures. */
const isExpectedRejection = (error: unknown): boolean =>
  error instanceof ArchiveAccessError ||
  error instanceof ArchiveInputError ||
  error instanceof ArchiveControlError;

/**
 * The error the reply describes. Expected rejections are shown as they are
 * and invalid options as invalid input; any other domain error is a
 * configuration fault, so the operator sees the generic failure with its
 * trace ID rather than a message meant for another place.
 */
const replyError = (error: unknown): unknown => {
  if (isExpectedRejection(error)) return error;
  if (error instanceof z.ZodError) return new ArchiveInputError('replies:archive.invalid_input');
  if (error instanceof DomainError)
    return new Error('Archive control misconfigured', { cause: error });
  return error;
};

/**
 * Replies privately so a rejected button never changes the shared panel; a
 * command replaces its deferred reply, or follows up privately once that
 * reply is a V2 panel.
 */
export const archiveFailure = async (
  interaction: ChatInputCommandInteraction | ButtonInteraction,
  bot: BaseBot,
  error: unknown,
): Promise<void> =>
  replyForError(
    interaction,
    bot,
    replyError(error),
    'replies:archive.failed',
    interaction.guildId,
    { followUpOnButton: true, expected: isExpectedRejection },
  );
