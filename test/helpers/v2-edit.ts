/**
 * Inspection of a Components V2 *edit* (`update` / `editReply`): it must
 * clear `content` and `embeds` so a legacy message converts in place, and is
 * otherwise held to the same limits as a new V2 message.
 */
import { expect } from 'vitest';

import { expectV2Payload, type ComponentJson } from './v2-message';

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
