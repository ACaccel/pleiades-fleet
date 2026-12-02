import { randomBytes } from 'node:crypto';
import type { AnnouncementAccent } from '../../persistence/repositories/announcement.repo';

/** Drafts live in memory until published or scheduled; a restart discards them. */
const DRAFT_LIFETIME_MS = 30 * 60 * 1000;
const MAX_DRAFTS = 500;

/** The uploaded image as the slash command received it; its URL is signed and expires. */
export interface DraftImage {
  readonly url: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
}

export interface AnnounceDraft {
  channelId: string | null;
  title: string | null;
  body: string;
  roleId: string | null;
  /** The publish time as typed; blank publishes now. */
  publishTime: string;
  accent: AnnouncementAccent;
  showAuthor: boolean;
  readonly image: DraftImage | null;
}

export interface AnnounceActor {
  readonly applicationId: string;
  readonly guildId: string;
  readonly userId: string;
}

export interface AnnounceSession {
  readonly id: string;
  readonly actor: AnnounceActor;
  readonly expiresAt: number;
  /** The private preview message; bound once the first preview is sent. */
  messageId?: string;
  draft: AnnounceDraft;
  modalNonce?: string;
  busy: boolean;
}

export class AnnounceNotice extends Error {
  public constructor(
    public readonly key: string,
    public readonly params?: Record<string, string | number>,
  ) {
    super(key);
    this.name = 'AnnounceNotice';
  }
}

export const sameActor = (left: AnnounceActor, right: AnnounceActor): boolean =>
  left.applicationId === right.applicationId &&
  left.guildId === right.guildId &&
  left.userId === right.userId;

export const token = (bytes: number): string => randomBytes(bytes).toString('base64url');

export class AnnounceSessions {
  private readonly drafts = new Map<string, AnnounceSession>();

  public constructor(private readonly now: () => number = Date.now) {}

  public open(actor: AnnounceActor, draft: AnnounceDraft): AnnounceSession {
    this.prune();
    if (this.drafts.size >= MAX_DRAFTS) throw new AnnounceNotice('replies:announce.busy');
    const session: AnnounceSession = {
      id: token(12),
      actor: { ...actor },
      expiresAt: this.now() + DRAFT_LIFETIME_MS,
      draft,
      busy: false,
    };
    this.drafts.set(session.id, session);
    return session;
  }

  /** The draft, only for its author and only from its own preview message. */
  public get(id: string, actor: AnnounceActor, messageId: string | undefined): AnnounceSession {
    this.prune();
    const session = this.drafts.get(id);
    if (!session) throw new AnnounceNotice('replies:announce.expired');
    if (!sameActor(session.actor, actor) || session.messageId !== messageId)
      throw new AnnounceNotice('replies:announce.forbidden');
    if (session.busy) throw new AnnounceNotice('replies:announce.busy');
    return session;
  }

  public close(id: string): void {
    this.drafts.delete(id);
  }

  public issueDraftNonce(session: AnnounceSession): string {
    session.modalNonce = token(8);
    return session.modalNonce;
  }

  /** Accept a draft modal once; a replayed or superseded form is refused. */
  public consumeDraftNonce(session: AnnounceSession, nonce: string): void {
    if (session.modalNonce === undefined || session.modalNonce !== nonce)
      throw new AnnounceNotice('replies:announce.expired');
    session.modalNonce = undefined;
  }

  private prune(): void {
    const now = this.now();
    for (const [id, session] of this.drafts)
      if (!session.busy && session.expiresAt <= now) this.drafts.delete(id);
  }
}

const stores = new WeakMap<object, AnnounceSessions>();

/** One store per bot, so two personalities in one process never share drafts. */
export const announceSessions = (host: object): AnnounceSessions => {
  let sessions = stores.get(host);
  if (!sessions) {
    sessions = new AnnounceSessions();
    stores.set(host, sessions);
  }
  return sessions;
};
