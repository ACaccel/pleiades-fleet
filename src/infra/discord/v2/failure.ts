/**
 * V2-safe delivery of a plain-text failure message.
 *
 * A Components V2 message rejects any edit that carries `content`
 * (`MESSAGE_CANNOT_USE_LEGACY_FIELDS_WITH_COMPONENTS_V2`), so an error path
 * must never `editReply({ content })` onto one. This helper answers in
 * place only when the acknowledged reply is a legacy message, and
 * otherwise sends the text as an ephemeral follow-up that leaves the V2
 * message untouched.
 */
import { DiscordAPIError, MessageFlags, RESTJSONErrorCodes } from 'discord.js';

/** The flags surface of a message, as discord.js and plain fixtures expose it. */
interface FlaggedMessage {
  readonly flags?: { has(flag: MessageFlags): boolean } | null;
}

/** Whether `message` is a Components V2 message. */
export const isComponentsV2Message = (message: FlaggedMessage | null | undefined): boolean =>
  message?.flags?.has(MessageFlags.IsComponentsV2) === true;

/** Discord's refusal to put `content` or `embeds` on a V2 message. */
export const isLegacyFieldsOnV2Error = (error: unknown): boolean =>
  error instanceof DiscordAPIError &&
  error.code === RESTJSONErrorCodes.InvalidFormBodyOrContentType &&
  /COMPONENTS_V2/.test(`${error.message} ${JSON.stringify(error.rawError)}`);

/** The interaction surface the failure path needs. */
export interface FailureTarget {
  readonly deferred: boolean;
  readonly replied: boolean;
  /**
   * Set by discord.js when the interaction created its own reply
   * (`reply` / `deferReply`); left `null` by `update` / `deferUpdate`,
   * which act on {@link FailureTarget.message}.
   */
  readonly ephemeral?: boolean | null;
  /** The message a component or modal interaction came from, when any. */
  readonly message?: FlaggedMessage | null;
  reply(options: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
  editReply(options: { content: string }): Promise<unknown>;
  followUp(options: { content: string; flags: MessageFlags.Ephemeral }): Promise<unknown>;
}

/**
 * Show `content` to the invoker without breaking a V2 message.
 *
 * - Not yet acknowledged: an ephemeral reply.
 * - Acknowledged by updating a V2 message (`editReply` would edit that
 *   message): an ephemeral follow-up.
 * - Otherwise: edit the reply, falling back to an ephemeral follow-up when
 *   Discord reports that the reply has become a V2 message.
 */
export const sendFailureText = async (target: FailureTarget, content: string): Promise<void> => {
  if (!target.deferred && !target.replied) {
    await target.reply({ content, flags: MessageFlags.Ephemeral });
    return;
  }
  if (typeof target.ephemeral !== 'boolean' && isComponentsV2Message(target.message)) {
    await target.followUp({ content, flags: MessageFlags.Ephemeral });
    return;
  }
  try {
    await target.editReply({ content });
  } catch (error) {
    if (!isLegacyFieldsOnV2Error(error)) throw error;
    await target.followUp({ content, flags: MessageFlags.Ephemeral });
  }
};
