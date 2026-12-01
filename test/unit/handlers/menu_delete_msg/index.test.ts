import { describe, expect, it, vi } from 'vitest';
import {
  DiscordAPIError,
  MessageFlags,
  MessageReferenceType,
  PermissionFlagsBits,
  PermissionsBitField,
  RESTJSONErrorCodes,
  type MessageContextMenuCommandInteraction,
} from 'discord.js';

import MenuDeleteMessage from '../../../../src/handlers/commands/menu_delete_msg';
import {
  hasStatefulComponents,
  isBlockedByComponents,
  isOrdinaryReply,
  resolveDeleteBasis,
} from '../../../../src/handlers/commands/menu_delete_msg/authority';
import { buildFakeBot } from '../../../fixtures/discord/bot-fake';

const BOT_ID = 'bot-1';
const USER_ID = 'user-1';

const unknownMessage = (): DiscordAPIError =>
  new DiscordAPIError(
    { message: 'Unknown Message', code: RESTJSONErrorCodes.UnknownMessage },
    RESTJSONErrorCodes.UnknownMessage,
    404,
    'DELETE',
    'https://discord.test/channels/c-1/messages/m-1',
    {},
  );

const json = (value: unknown) => ({ toJSON: () => value });
const row = (...customIds: string[]) =>
  json({ type: 1, components: customIds.map((custom_id) => ({ type: 2, custom_id })) });

interface Scenario {
  readonly authorId?: string;
  readonly guildId?: string | null;
  readonly permissions?: bigint[];
  readonly admin?: boolean;
  readonly interactionUserId?: string;
  readonly reference?: { type: MessageReferenceType; messageId?: string } | null;
  readonly fetchReference?: () => Promise<{ author: { id: string } }>;
  readonly components?: { toJSON(): unknown }[];
  readonly deleteMessage?: () => Promise<unknown>;
}

const run = async (scenario: Scenario = {}) => {
  const editReply = vi.fn(async (_payload: { content: string }) => undefined);
  const deferReply = vi.fn(async (_options: unknown) => undefined);
  const deleteMessage = vi.fn(scenario.deleteMessage ?? (async () => undefined));
  const fetchReference = vi.fn(
    scenario.fetchReference ?? (async () => ({ author: { id: 'someone-else' } })),
  );
  const interaction = {
    deferred: true,
    replied: false,
    deferReply,
    editReply,
    user: { id: USER_ID },
    guildId: scenario.guildId === undefined ? 'g-1' : scenario.guildId,
    memberPermissions:
      scenario.permissions === undefined ? null : new PermissionsBitField(scenario.permissions),
    targetMessage: {
      id: 'm-1',
      channelId: 'c-1',
      author: { id: scenario.authorId ?? BOT_ID },
      interactionMetadata:
        scenario.interactionUserId === undefined
          ? null
          : { user: { id: scenario.interactionUserId } },
      reference: scenario.reference ?? null,
      components: scenario.components ?? [],
      fetchReference,
      delete: deleteMessage,
    },
  } as unknown as MessageContextMenuCommandInteraction;
  const { bot, logger } = buildFakeBot({
    clientId: BOT_ID,
    isAdmin: (id: string) => scenario.admin === true && id === USER_ID,
  });
  await new MenuDeleteMessage().execute(interaction, bot);
  return {
    content: editReply.mock.calls.at(-1)?.[0].content,
    deferOptions: deferReply.mock.calls[0]?.[0],
    deleteMessage,
    fetchReference,
    logger,
  };
};

const reply = { type: MessageReferenceType.Default, messageId: 'parent-1' };

describe('menu_delete_msg', () => {
  it('answers privately', async () => {
    const result = await run({ interactionUserId: USER_ID });

    expect(result.deferOptions).toEqual({ flags: MessageFlags.Ephemeral });
  });

  it('refuses a message another account sent', async () => {
    const result = await run({ authorId: 'other-bot', admin: true });

    expect(result.content).toBe('replies:menu_delete_msg.not_own');
    expect(result.deleteMessage).not.toHaveBeenCalled();
  });

  it('lets the member who triggered a response delete it and logs the basis', async () => {
    const result = await run({ interactionUserId: USER_ID });

    expect(result.deleteMessage).toHaveBeenCalledOnce();
    expect(result.content).toBe('replies:menu_delete_msg.deleted');
    expect(result.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: 'm-1', userId: USER_ID, basis: 'requester' }),
      expect.any(String),
    );
  });

  it('lets the author of the replied-to message delete the reply', async () => {
    const result = await run({
      reference: reply,
      fetchReference: async () => ({ author: { id: USER_ID } }),
    });

    expect(result.deleteMessage).toHaveBeenCalledOnce();
  });

  it('refuses a member with no link to the message', async () => {
    const result = await run({ interactionUserId: 'someone-else', reference: reply });

    expect(result.content).toBe('replies:menu_delete_msg.forbidden');
    expect(result.deleteMessage).not.toHaveBeenCalled();
  });

  it('treats a deleted reply parent as no link', async () => {
    const result = await run({
      reference: reply,
      fetchReference: async () => {
        throw unknownMessage();
      },
    });

    expect(result.content).toBe('replies:menu_delete_msg.forbidden');
  });

  it('protects stateful panels from origin-based requesters', async () => {
    const result = await run({
      interactionUserId: USER_ID,
      components: [row('toggle_role|r-1')],
    });

    expect(result.content).toBe('replies:menu_delete_msg.protected');
    expect(result.deleteMessage).not.toHaveBeenCalled();
  });

  it('lets a requester delete a message carrying only page turns', async () => {
    const result = await run({
      interactionUserId: USER_ID,
      components: [row('level_page|u-1|2', 'gallery_page|src|id|n')],
    });

    expect(result.deleteMessage).toHaveBeenCalledOnce();
  });

  it('lets members who manage messages delete stateful panels', async () => {
    const result = await run({
      permissions: [PermissionFlagsBits.ManageMessages],
      components: [row('activity|join')],
    });

    expect(result.deleteMessage).toHaveBeenCalledOnce();
    expect(result.fetchReference).not.toHaveBeenCalled();
  });

  it('lets bot admins delete any of its messages', async () => {
    const result = await run({ admin: true, components: [row('roll_call|close')] });

    expect(result.deleteMessage).toHaveBeenCalledOnce();
  });

  it('lets a DM recipient delete any bot message there', async () => {
    const result = await run({ guildId: null });

    expect(result.deleteMessage).toHaveBeenCalledOnce();
  });

  it('reports a message that is already gone', async () => {
    const result = await run({
      interactionUserId: USER_ID,
      deleteMessage: async () => {
        throw unknownMessage();
      },
    });

    expect(result.content).toBe('replies:menu_delete_msg.gone');
  });

  it('reports other deletion failures with a trace id', async () => {
    const result = await run({
      interactionUserId: USER_ID,
      deleteMessage: async () => {
        throw new Error('network');
      },
    });

    expect(result.content).toBe('replies:menu_delete_msg.failed');
  });
});

describe('menu_delete_msg authority', () => {
  const request = { userId: USER_ID, guildId: 'g-1', memberPermissions: null, isAdmin: false };
  const noLink = { interactionUserId: undefined, isReply: false };

  it('checks authority before fetching the replied-to message', async () => {
    const fetch = vi.fn(async () => USER_ID);

    await expect(
      resolveDeleteBasis({ ...request, isAdmin: true }, { ...noLink, isReply: true }, fetch),
    ).resolves.toBe('admin');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not fetch a parent for a non-reply', async () => {
    const fetch = vi.fn(async () => USER_ID);

    await expect(resolveDeleteBasis(request, noLink, fetch)).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('finds ids nested in layout components', () => {
    const container = json({
      type: 17,
      components: [{ type: 9, accessory: { type: 2, custom_id: 'thread_claim|approve' } }],
    });

    expect(hasStatefulComponents([container])).toBe(true);
  });

  it('ignores link buttons, which carry no id', () => {
    expect(hasStatefulComponents([json({ type: 1, components: [{ type: 2, url: 'x' }] })])).toBe(
      false,
    );
  });

  it('blocks stateful components only for origin-based bases', () => {
    expect(isBlockedByComponents('requester', true)).toBe(true);
    expect(isBlockedByComponents('replied_author', true)).toBe(true);
    expect(isBlockedByComponents('manager', true)).toBe(false);
    expect(isBlockedByComponents('direct_message', true)).toBe(false);
    expect(isBlockedByComponents('requester', false)).toBe(false);
  });

  it('treats forwards as no reply', () => {
    expect(isOrdinaryReply({ type: MessageReferenceType.Forward, messageId: 'm' })).toBe(false);
    expect(isOrdinaryReply({ type: MessageReferenceType.Default, messageId: 'm' })).toBe(true);
    expect(isOrdinaryReply(null)).toBe(false);
  });
});
