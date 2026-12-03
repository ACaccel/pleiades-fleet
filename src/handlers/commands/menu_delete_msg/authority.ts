import { MessageReferenceType, PermissionFlagsBits, type PermissionsBitField } from 'discord.js';
import { customIdPrefix } from '../../../infra/discord/custom-id';

/** Why the requester may delete the bot's message; `undefined` means they may not. */
export type DeleteBasis = 'admin' | 'manager' | 'direct_message' | 'requester' | 'replied_author';

export interface DeleteRequest {
  readonly userId: string;
  readonly guildId: string | null;
  readonly memberPermissions: Readonly<PermissionsBitField> | null;
  readonly isAdmin: boolean;
}

export interface DeleteTarget {
  /** Initiator of the interaction whose response this message is. */
  readonly interactionUserId: string | undefined;
  /** Whether the message is an ordinary reply, whose parent author can be looked up. */
  readonly isReply: boolean;
}

/**
 * Component ids whose handlers keep no state behind the message, so deleting
 * the message cannot orphan a record. Anything not listed is treated as
 * stateful, so a new component type is protected until it is classified.
 */
const STATELESS_COMPONENT_HANDLERS: ReadonlySet<string> = new Set([
  'gallery_page',
  'level_page',
  'db_page',
  'help_category',
]);

/** Bases that rest on the requester's link to the message rather than on authority. */
const ORIGIN_BASES: ReadonlySet<DeleteBasis> = new Set(['requester', 'replied_author']);

/**
 * Resolve the basis on which `request` may delete a bot message. The parent
 * author of a reply is fetched only when no cheaper basis applies.
 */
export const resolveDeleteBasis = async (
  request: DeleteRequest,
  target: DeleteTarget,
  fetchRepliedAuthorId: () => Promise<string | undefined>,
): Promise<DeleteBasis | undefined> => {
  if (request.isAdmin) return 'admin';
  if (request.memberPermissions?.has(PermissionFlagsBits.ManageMessages) === true) return 'manager';
  if (request.guildId === null) return 'direct_message';
  if (target.interactionUserId === request.userId) return 'requester';
  if (target.isReply && (await fetchRepliedAuthorId()) === request.userId) return 'replied_author';
  return undefined;
};

const collectCustomIds = (value: unknown, ids: string[]): void => {
  if (Array.isArray(value)) {
    for (const item of value) collectCustomIds(item, ids);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'custom_id' && typeof child === 'string') ids.push(child);
    else collectCustomIds(child, ids);
  }
};

/**
 * Whether a message's components include any stateful control. Components
 * are read from their API JSON so nested layouts (action rows, containers,
 * section accessories) are covered alike; link buttons carry no id.
 */
export const hasStatefulComponents = (components: readonly { toJSON(): unknown }[]): boolean => {
  const ids: string[] = [];
  for (const component of components) collectCustomIds(component.toJSON(), ids);
  return ids.some((id) => !STATELESS_COMPONENT_HANDLERS.has(customIdPrefix(id)));
};

/** Stateful components block deletion only for origin-based requesters. */
export const isBlockedByComponents = (basis: DeleteBasis, statefulComponents: boolean): boolean =>
  statefulComponents && ORIGIN_BASES.has(basis);

/** Only an ordinary reply names a parent whose author is the requester; forwards do not. */
export const isOrdinaryReply = (
  reference: { readonly type: MessageReferenceType; readonly messageId?: string } | null,
): boolean =>
  reference !== null &&
  reference.type === MessageReferenceType.Default &&
  reference.messageId !== undefined;
