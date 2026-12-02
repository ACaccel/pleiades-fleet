import { randomBytes } from 'node:crypto';
import {
  cloneSettings,
  GuildSettingsError,
  type GuildSettings,
  type GuildSettingsActor,
  type GuildSettingsSnapshot,
} from '../../core/guild-settings';

/** Raw values a settings form submitted, kept so a rejected form can be filled in again. */
export type SettingsFormValues = Readonly<Record<string, string | readonly string[]>>;

/** The last change an editor saved from this panel, which "Undo" restores. */
interface SettingsUndo {
  readonly token: string;
  readonly form: string;
  /** Revision the change produced; undo conflicts if those fields changed since. */
  readonly revision: number;
  readonly after: GuildSettings;
  readonly before: GuildSettings;
  readonly paths: readonly string[];
}

/** Idle lifetime of a panel; each use extends it. */
const SETTINGS_SESSION_IDLE_MS = 600000;

export interface GuildSettingsSession {
  readonly id: string;
  readonly botId: string;
  readonly guildId: string;
  readonly userId: string;
  messageId?: string;
  expiresAt: number;
  baseRevision: number;
  base: GuildSettings;
  draft: GuildSettings;
  pending: boolean;
  saving: boolean;
  operationId?: string;
  modalNonce?: string;
  modalContext?: string;
  pendingSettings?: GuildSettings;
  pendingActor?: GuildSettingsActor;
  cancellationOperationId?: string;
  /** Where the panel message currently is, so a save can re-render it. */
  view?: string;
  retry?: { readonly form: string; readonly values: SettingsFormValues };
  undo?: SettingsUndo;
}
/**
 * In-memory panel sessions of the `/settings` editor, per bot process.
 *
 * A session is bound to its bot, guild, user and panel message, so another
 * member or a copied panel cannot use it. It expires after ten idle minutes
 * (each use extends it) and on restart; an expired panel must be reopened. A
 * user holds one session per guild, so opening a panel retires the previous
 * one. A modal opens with a one-use nonce tied to its form (`modalNonce`), so
 * a replayed or stale submission is refused.
 */
export class GuildSettingsSessions {
  private readonly sessions = new Map<string, GuildSettingsSession>();
  constructor(
    private readonly now: () => number = Date.now,
    private readonly maximum = 1000,
  ) {}
  open(actor: GuildSettingsActor, snapshot: GuildSettingsSnapshot): GuildSettingsSession {
    this.prune();
    for (const [id, session] of this.sessions) {
      if (
        session.botId === actor.botId &&
        session.guildId === actor.guildId &&
        session.userId === actor.userId
      )
        this.sessions.delete(id);
    }
    if (this.sessions.size >= this.maximum)
      throw new GuildSettingsError('unavailable', 'Session capacity reached');
    const session: GuildSettingsSession = {
      id: randomBytes(18).toString('base64url'),
      botId: actor.botId,
      guildId: actor.guildId,
      userId: actor.userId,
      expiresAt: this.now() + SETTINGS_SESSION_IDLE_MS,
      baseRevision: snapshot.revision,
      base: cloneSettings(snapshot.settings),
      draft: cloneSettings(snapshot.settings),
      pending: false,
      saving: false,
      ...(actor.messageId === undefined ? {} : { messageId: actor.messageId }),
    };
    this.sessions.set(session.id, session);
    return session;
  }
  get(id: string, actor: GuildSettingsActor): GuildSettingsSession {
    this.prune();
    const session = this.sessions.get(id);
    if (!session) throw new GuildSettingsError('expired');
    if (
      session.botId !== actor.botId ||
      session.guildId !== actor.guildId ||
      session.userId !== actor.userId ||
      session.messageId !== actor.messageId
    )
      throw new GuildSettingsError('forbidden');
    session.expiresAt = this.now() + SETTINGS_SESSION_IDLE_MS;
    return session;
  }
  forgetGuild(guildId: string): void {
    for (const [id, session] of this.sessions)
      if (session.guildId === guildId) this.sessions.delete(id);
  }
  close(id: string): void {
    this.sessions.delete(id);
  }
  private prune(): void {
    for (const [id, session] of this.sessions)
      if (session.expiresAt <= this.now()) this.sessions.delete(id);
  }
}
