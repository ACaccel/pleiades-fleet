/**
 * In-memory {@link AnnouncementRepo} and a minimal Discord guild for the
 * `/announce` service, handler and plugin tests. The fake mirrors the
 * Mongo repository's conditional state changes, so the single-claim and
 * revision guards can be exercised without a database.
 */
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { vi } from 'vitest';
import { ok } from '../../src/core/result';
import type {
  Announcement,
  AnnouncementFailure,
  AnnouncementPatch,
  AnnouncementRepo,
  AnnouncementStatus,
  NewAnnouncement,
} from '../../src/persistence/repositories/announcement.repo';

const PENDING: readonly AnnouncementStatus[] = ['scheduled', 'failed', 'missed'];

export class FakeAnnouncementRepo implements AnnouncementRepo {
  public readonly posts = new Map<string, Announcement & { claimedBy?: string }>();

  public seed(post: Announcement): void {
    this.posts.set(post.id, post);
  }

  private change(
    id: string,
    when: (post: Announcement & { claimedBy?: string }) => boolean,
    patch: Partial<Announcement & { claimedBy?: string }>,
  ): (Announcement & { claimedBy?: string }) | undefined {
    const post = this.posts.get(id);
    if (!post || !when(post)) return undefined;
    const next = { ...post, ...patch };
    this.posts.set(id, next);
    return next;
  }

  private static view(post: Announcement & { claimedBy?: string }): Announcement {
    const { claimedBy: _claimed, imageData: _data, ...rest } = post;
    return rest;
  }

  public async create(input: NewAnnouncement, now: number) {
    const { image, ...rest } = input;
    const post: Announcement = {
      ...rest,
      image: image ? { name: image.name, contentType: image.contentType, size: image.size } : null,
      ...(image ? { imageData: image.data } : {}),
      status: 'scheduled',
      messageId: null,
      revision: 0,
      updatedAt: now,
    };
    this.posts.set(post.id, post);
    return ok(FakeAnnouncementRepo.view(post));
  }

  public async find(botId: string, id: string) {
    const post = this.posts.get(id);
    return ok(post?.botId === botId ? FakeAnnouncementRepo.view(post) : undefined);
  }

  public async listScheduled(botId: string) {
    return ok(
      [...this.posts.values()]
        .filter((post) => post.botId === botId && post.status === 'scheduled')
        .map(FakeAnnouncementRepo.view),
    );
  }

  public async listForManage(botId: string, publishedSince: number) {
    return ok(
      [...this.posts.values()]
        .filter(
          (post) =>
            post.botId === botId &&
            ([...PENDING, 'publishing'].includes(post.status) ||
              (post.status === 'published' && (post.publishedAt ?? 0) >= publishedSince)),
        )
        .map(FakeAnnouncementRepo.view),
    );
  }

  public async claim(_botId: string, id: string, processId: string, now: number) {
    const post = this.change(id, (entry) => entry.status === 'scheduled', {
      status: 'publishing',
      claimedBy: processId,
      updatedAt: now,
    });
    if (!post) return ok(undefined);
    const { claimedBy: _claimed, ...rest } = post;
    return ok<Announcement | undefined>(rest);
  }

  public async markPublished(
    _botId: string,
    id: string,
    processId: string,
    published: { messageId: string; lineMessageId?: string; publishedBy: string; at: number },
  ) {
    const post = this.change(
      id,
      (entry) => entry.status === 'publishing' && entry.claimedBy === processId,
      {
        status: 'published',
        messageId: published.messageId,
        ...(published.lineMessageId === undefined
          ? {}
          : { lineMessageId: published.lineMessageId }),
        publishedBy: published.publishedBy,
        publishedAt: published.at,
        claimedBy: undefined,
        imageData: undefined,
      },
    );
    return ok(post !== undefined);
  }

  public async markFailed(
    _botId: string,
    id: string,
    processId: string,
    failure: AnnouncementFailure,
  ) {
    const post = this.change(
      id,
      (entry) => entry.status === 'publishing' && entry.claimedBy === processId,
      { status: 'failed', failure, claimedBy: undefined },
    );
    return ok(post !== undefined);
  }

  public async markMissed(_botId: string, id: string) {
    return ok(
      this.change(id, (entry) => entry.status === 'scheduled', { status: 'missed' }) !== undefined,
    );
  }

  public async failInterrupted(_botId: string, processId: string) {
    let count = 0;
    for (const post of this.posts.values())
      if (post.status === 'publishing' && post.claimedBy !== processId) {
        this.posts.set(post.id, { ...post, status: 'failed', failure: 'interrupted' });
        count += 1;
      }
    return ok(count);
  }

  public async updateContent(
    _botId: string,
    id: string,
    revision: number,
    statuses: readonly AnnouncementStatus[],
    patch: AnnouncementPatch,
    now: number,
  ) {
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as AnnouncementPatch;
    const post = this.change(
      id,
      (entry) => entry.revision === revision && statuses.includes(entry.status),
      { ...defined, revision: revision + 1, updatedAt: now },
    );
    return ok(post ? FakeAnnouncementRepo.view(post) : undefined);
  }

  public async reschedule(_botId: string, id: string, publishAt: number, now: number) {
    const current = this.posts.get(id);
    const post = this.change(id, (entry) => PENDING.includes(entry.status), {
      status: 'scheduled',
      publishAt,
      failure: undefined,
      revision: (current?.revision ?? 0) + 1,
      updatedAt: now,
    });
    return ok(post ? FakeAnnouncementRepo.view(post) : undefined);
  }

  public async cancel(_botId: string, id: string) {
    return ok(
      this.change(id, (entry) => PENDING.includes(entry.status), {
        status: 'cancelled',
        imageData: undefined,
      }) !== undefined,
    );
  }

  public async markDeleted(_botId: string, id: string) {
    return ok(
      this.change(id, (entry) => entry.status === 'published', { status: 'deleted' }) !== undefined,
    );
  }
}

export const GUILD_ID = '900000000000000001';
export const CHANNEL_ID = '100000000000000001';
export const ROLE_ID = '300000000000000001';
export const AUTHOR_ID = '200000000000000001';

export const announcementFixture = (overrides: Partial<Announcement> = {}): Announcement => ({
  id: 'post-1',
  botId: 'bot-1',
  guildId: GUILD_ID,
  channelId: CHANNEL_ID,
  authorId: AUTHOR_ID,
  title: 'Maintenance',
  body: 'The server restarts tonight.',
  roleId: null,
  accent: 'info',
  showAuthor: true,
  image: null,
  status: 'scheduled',
  publishAt: 1_000_000,
  messageId: null,
  revision: 0,
  createdAt: 500_000,
  updatedAt: 500_000,
  ...overrides,
});

const permissionSet = (flags: readonly bigint[]) => ({
  has: (wanted: bigint | readonly bigint[]) =>
    (Array.isArray(wanted) ? wanted : [wanted]).every((flag) => flags.includes(flag)),
});

export interface GuildHarnessOptions {
  /** Flags the bot holds in the channel; View Channel, Send Messages and Attach Files by default. */
  readonly botFlags?: readonly bigint[];
  /** Flags every member holds in the channel; View Channel and Send Messages by default. */
  readonly memberFlags?: readonly bigint[];
  /** Guild-level permissions of members; none by default. */
  readonly memberGuildFlags?: readonly bigint[];
  readonly memberRoleIds?: readonly string[];
  readonly channelType?: ChannelType;
  readonly roleMentionable?: boolean;
  /** Member IDs `members.fetch` reports as unknown. */
  readonly departed?: readonly string[];
}

/** A guild with one text channel and one role, and spies for what posting does. */
export const buildAnnouncementGuild = (options: GuildHarnessOptions = {}) => {
  const botFlags = options.botFlags ?? [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.AttachFiles,
  ];
  const memberFlags = options.memberFlags ?? [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
  ];
  const me = { id: 'bot-user', isBot: true };
  const edit = vi.fn(async () => undefined);
  let sent = 0;
  /** Every send gets the next ID: `400000000000000001`, then `…02`, so a ping line and its card differ. */
  const send = vi.fn(async () => {
    sent += 1;
    return {
      id: `40000000000000000${sent}`,
      attachments: new Map([['a1', { id: 'a1' }]]),
      edit,
    };
  });
  const deleteMessage = vi.fn(async () => undefined);
  const channel = {
    id: CHANNEL_ID,
    guildId: GUILD_ID,
    type: options.channelType ?? ChannelType.GuildText,
    send,
    isTextBased: () => true,
    permissionsFor: (member: { id: string }) =>
      permissionSet(member.id === me.id ? botFlags : memberFlags),
    messages: { edit, delete: deleteMessage },
  };
  const role = { id: ROLE_ID, mentionable: options.roleMentionable ?? true };
  const member = (id: string) => ({
    id,
    guild,
    permissions: permissionSet(options.memberGuildFlags ?? []),
    roles: { cache: new Map((options.memberRoleIds ?? []).map((roleId) => [roleId, {}])) },
  });
  const guild = {
    id: GUILD_ID,
    ownerId: 'owner',
    channels: {
      cache: new Map([[CHANNEL_ID, channel]]),
      fetch: vi.fn(async () => null),
    },
    roles: { cache: new Map([[ROLE_ID, role]]), fetch: vi.fn(async () => null) },
    members: {
      me,
      fetchMe: vi.fn(async () => me),
      fetch: vi.fn(async ({ user }: { user: string }) => {
        if ((options.departed ?? []).includes(user))
          throw Object.assign(new Error('gone'), { code: 10007 });
        return member(user);
      }),
    },
  };
  return { guild, channel, send, edit, deleteMessage, member, role };
};
