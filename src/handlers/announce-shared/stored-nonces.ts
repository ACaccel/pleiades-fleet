import { AnnounceNotice, sameActor, token, type AnnounceActor } from './session';

const NONCE_LIFETIME_MS = 15 * 60 * 1000;
const MAX_NONCES = 2000;

/** One-use permission to submit a modal about a stored post. */
interface StoredNonce {
  readonly actor: AnnounceActor;
  readonly target: string;
  readonly action: string;
  readonly revision: number;
  readonly expiresAt: number;
}

/**
 * Forms about stored posts carry a nonce bound to the member, the post,
 * the action and the revision the form showed; each is accepted once.
 */
export class StoredNonces {
  private readonly nonces = new Map<string, StoredNonce>();

  public constructor(private readonly now: () => number = Date.now) {}

  public issue(actor: AnnounceActor, target: string, action: string, revision: number): string {
    this.prune();
    if (this.nonces.size >= MAX_NONCES) throw new AnnounceNotice('replies:announce.busy');
    const nonce = token(8);
    this.nonces.set(nonce, {
      actor: { ...actor },
      target,
      action,
      revision,
      expiresAt: this.now() + NONCE_LIFETIME_MS,
    });
    return nonce;
  }

  /** The revision the form was opened at; refused for anyone or anything else. */
  public consume(nonce: string, actor: AnnounceActor, target: string, action: string): number {
    this.prune();
    const entry = this.nonces.get(nonce);
    if (
      !entry ||
      !sameActor(entry.actor, actor) ||
      entry.target !== target ||
      entry.action !== action
    )
      throw new AnnounceNotice('replies:announce.expired');
    this.nonces.delete(nonce);
    return entry.revision;
  }

  private prune(): void {
    const now = this.now();
    for (const [nonce, entry] of this.nonces) if (entry.expiresAt <= now) this.nonces.delete(nonce);
  }
}

const stores = new WeakMap<object, StoredNonces>();

/** One store per bot, like the draft sessions. */
export const storedNonces = (host: object): StoredNonces => {
  let nonces = stores.get(host);
  if (!nonces) {
    nonces = new StoredNonces();
    stores.set(host, nonces);
  }
  return nonces;
};
