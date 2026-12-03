/**
 * The `prefix|part|...` custom-ID format every component and modal uses.
 *
 * The dispatcher routes on the leading segment (the handler's directory
 * name); the remaining parts are the handler's payload. Payloads carry no
 * authority: a handler re-derives every permission from the interaction.
 */

/** Discord's limit for a component or modal custom ID. */
export const MAX_CUSTOM_ID_LENGTH = 100;

const SEPARATOR = '|';

type Parts<N extends number, Acc extends string[] = []> = Acc['length'] extends N
  ? Acc
  : Parts<N, [...Acc, string]>;

/**
 * `prefix|part|...`. Throws on a part containing the separator or an ID
 * over {@link MAX_CUSTOM_ID_LENGTH}: Discord would reject the whole message,
 * so the mistake surfaces where the ID is built instead.
 */
export const encodeId = (prefix: string, ...parts: readonly (string | number)[]): string => {
  const segments = [prefix, ...parts.map(String)];
  if (segments.some((segment) => segment.includes(SEPARATOR))) {
    throw new TypeError(`Custom ID part contains "${SEPARATOR}": ${segments.join(', ')}`);
  }
  const id = segments.join(SEPARATOR);
  if (id.length > MAX_CUSTOM_ID_LENGTH) {
    throw new RangeError(`Custom ID exceeds ${MAX_CUSTOM_ID_LENGTH} characters: ${id}`);
  }
  return id;
};

/**
 * The `arity` parts after `prefix`, or `undefined` for an ID with another
 * prefix, another number of parts or more than {@link MAX_CUSTOM_ID_LENGTH}
 * characters. Such an ID belongs to an older release or another handler;
 * the caller refuses it rather than guessing.
 */
export const decodeId = <N extends number>(
  raw: string,
  prefix: string,
  arity: N,
): Parts<N> | undefined => {
  if (raw.length > MAX_CUSTOM_ID_LENGTH) return undefined;
  const [head, ...parts] = raw.split(SEPARATOR);
  if (head !== prefix || parts.length !== arity) return undefined;
  return parts as Parts<N>;
};

/** The routing prefix of any custom ID. */
export const customIdPrefix = (raw: string): string => raw.split(SEPARATOR, 1)[0] ?? '';
