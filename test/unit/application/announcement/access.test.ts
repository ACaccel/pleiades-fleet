import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  canPublishAnnouncements,
  checkAnnouncementTarget,
} from '../../../../src/application/announcement/access';
import {
  AUTHOR_ID,
  buildAnnouncementGuild,
  CHANNEL_ID,
  GUILD_ID,
  ROLE_ID,
} from '../../../fixtures/announcement';

const settings = (publisherRoleIds: string[]) => ({ announcements: { publisherRoleIds } }) as never;

describe('canPublishAnnouncements', () => {
  it('allows Manage Server, bot admins and publisher roles only', () => {
    const manager = buildAnnouncementGuild({
      memberGuildFlags: [PermissionFlagsBits.ManageGuild],
    }).member('m');
    const plain = buildAnnouncementGuild().member('p');
    const staff = buildAnnouncementGuild({ memberRoleIds: ['500000000000000001'] }).member('s');
    const none = () => false;
    expect(canPublishAnnouncements(manager as never, settings([]), none)).toBe(true);
    expect(canPublishAnnouncements(plain as never, settings([]), (id) => id === 'p')).toBe(true);
    expect(canPublishAnnouncements(staff as never, settings(['500000000000000001']), none)).toBe(
      true,
    );
    expect(canPublishAnnouncements(staff as never, settings([]), none)).toBe(false);
    expect(canPublishAnnouncements(staff as never, undefined, none)).toBe(false);
    expect(canPublishAnnouncements(plain as never, settings([]), none)).toBe(false);
  });

  it('allows the server owner', () => {
    const owner = buildAnnouncementGuild().member('owner');
    expect(canPublishAnnouncements(owner as never, undefined, () => false)).toBe(true);
  });
});

describe('checkAnnouncementTarget', () => {
  const check = (
    options: Parameters<typeof buildAnnouncementGuild>[0],
    request: { roleId?: string | null; hasImage?: boolean; channelId?: string } = {},
  ) => {
    const h = buildAnnouncementGuild(options);
    return checkAnnouncementTarget(h.guild as never, {
      channelId: request.channelId ?? CHANNEL_ID,
      roleId: request.roleId ?? null,
      hasImage: request.hasImage ?? false,
      publisher: h.member(AUTHOR_ID) as never,
    });
  };

  it('accepts a text channel both can post in', async () => {
    expect((await check({})).ok).toBe(true);
  });

  it('refuses a missing channel and a channel of another type', async () => {
    expect(await check({}, { channelId: '100000000000000009' })).toEqual({
      ok: false,
      failure: 'channel_unavailable',
    });
    expect(await check({ channelType: ChannelType.GuildVoice })).toMatchObject({
      failure: 'channel_unavailable',
    });
  });

  it('names the permissions the bot lacks, Attach Files only with an image', async () => {
    const flags = [PermissionFlagsBits.ViewChannel];
    expect(await check({ botFlags: flags }, { hasImage: true })).toEqual({
      ok: false,
      failure: 'bot_permissions',
      missing: ['send', 'attach'],
    });
  });

  it('refuses a publisher who cannot send in the channel', async () => {
    expect(await check({ memberFlags: [PermissionFlagsBits.ViewChannel] })).toEqual({
      ok: false,
      failure: 'publisher_permissions',
      missing: ['send'],
    });
  });

  it('refuses @everyone and unknown roles', async () => {
    expect(await check({}, { roleId: GUILD_ID })).toEqual({
      ok: false,
      failure: 'role_unavailable',
    });
    expect(await check({}, { roleId: '300000000000000009' })).toMatchObject({
      failure: 'role_unavailable',
    });
  });

  it('needs Mention Everyone from both bot and publisher for a non-mentionable role', async () => {
    const send = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages];
    const mention = [...send, PermissionFlagsBits.MentionEveryone];
    expect(await check({ roleMentionable: false }, { roleId: ROLE_ID })).toMatchObject({
      failure: 'role_not_mentionable',
      subject: 'bot',
    });
    expect(
      await check(
        { roleMentionable: false, botFlags: mention, memberFlags: send },
        { roleId: ROLE_ID },
      ),
    ).toMatchObject({ failure: 'role_not_mentionable', subject: 'publisher' });
    expect(
      (
        await check(
          { roleMentionable: false, botFlags: mention, memberFlags: mention },
          { roleId: ROLE_ID },
        )
      ).ok,
    ).toBe(true);
    expect((await check({}, { roleId: ROLE_ID })).ok).toBe(true);
  });
});
