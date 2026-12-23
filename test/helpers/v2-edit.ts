/**
 * Inspection of a Components V2 *edit* (`update` / `editReply`): it must
 * clear `content` and `embeds` so a legacy message converts in place, and is
 * otherwise held to the same limits as a new V2 message.
 */
import { DiscordAPIError } from 'discord.js';
import { expect } from 'vitest';

import { expectV2Payload, type ComponentJson } from '../fixtures/discord/v2-card';

interface EditPayload {
  readonly components?: readonly unknown[];
  readonly flags?: unknown;
  readonly content?: unknown;
  readonly embeds?: unknown;
}

/** Asserts the edit clears the legacy fields and is a valid V2 payload; returns its components. */
export const expectV2Edit = (payload: EditPayload): ComponentJson[] => {
  expect(payload.content).toBe('');
  expect(payload.embeds).toEqual([]);
  const { content: _content, embeds: _embeds, ...rest } = payload;
  return expectV2Payload(rest);
};

/**
 * Makes `editReply` behave like Discord for a reply that is already a V2
 * message: an edit that carries `content` or `embeds` is rejected with
 * `MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2`. Call it once the
 * code under test has posted its V2 reply.
 */
export const rejectLegacyEdits = (interaction: {
  editReply: (payload: never) => Promise<unknown>;
}): void => {
  const deliver = interaction.editReply.bind(interaction);
  interaction.editReply = async (payload: never) => {
    const { content, embeds } = payload as { content?: string; embeds?: unknown[] };
    if ((content !== undefined && content !== '') || (embeds?.length ?? 0) > 0)
      throw new DiscordAPIError(
        {
          code: 50035,
          message: 'Invalid Form Body',
          errors: {
            content: {
              _errors: [
                {
                  code: 'MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2',
                  message:
                    'The content field cannot be used when using MessageFlags.IS_COMPONENTS_V2',
                },
              ],
            },
          },
        },
        50035,
        400,
        'PATCH',
        '/webhooks/1/token/messages/@original',
        { files: undefined, body: {} },
      );
    return deliver(payload);
  };
};
