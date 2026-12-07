/**
 * Usage feature ids. One id names one feature across logs, counters and
 * reports; the family prefix decides its {@link UsageKind}.
 *
 * - Interactions: the id of `describeInteraction` (`cmd:/talk`, `ctx:<name>`,
 *   `btn:<prefix>`, `select:<prefix>`, `modal:<prefix>`).
 * - Responses to a member's message: `auto_reply:keyword|random|long_hair|dice`,
 *   `preview:<provider>`, `gallery:open`, `llm_chat:reply`.
 * - Broadcasts without a member trigger: `feed:post:<platform>`,
 *   `earthquake:report`, `earthquake:alert`, `notify:relay`.
 * - Baseline: `guild:messages`, every human guild message.
 */
import type { InteractionFeatureId } from '../../infra/discord/interaction-feature';
import type { UsageKind } from '../../persistence/schemas';

type ResponseFeature =
  | `auto_reply:${'keyword' | 'random' | 'long_hair' | 'dice'}`
  | `preview:${string}`
  | 'gallery:open'
  | 'llm_chat:reply';
type BroadcastFeature =
  `feed:post:${string}` | 'earthquake:report' | 'earthquake:alert' | 'notify:relay';

/** Every feature id the recorder accepts. */
export type UsageFeature = InteractionFeatureId | ResponseFeature | BroadcastFeature;

/** The baseline feature counting human guild messages. */
export const GUILD_MESSAGES_FEATURE = 'guild:messages';

const KIND_BY_FAMILY: Readonly<Record<string, UsageKind>> = {
  cmd: 'interaction',
  ctx: 'interaction',
  btn: 'interaction',
  select: 'interaction',
  modal: 'interaction',
  auto_reply: 'response',
  preview: 'response',
  gallery: 'response',
  llm_chat: 'response',
  feed: 'broadcast',
  earthquake: 'broadcast',
  notify: 'broadcast',
  guild: 'baseline',
};

/**
 * The kind of a feature id, from its family prefix.
 *
 * @throws {TypeError} for an id outside the known families.
 */
export const usageKindOf = (feature: string): UsageKind => {
  const family = feature.slice(0, feature.indexOf(':'));
  const kind = KIND_BY_FAMILY[family];
  if (kind === undefined) throw new TypeError(`usageKindOf: unknown feature family: ${feature}`);
  return kind;
};
