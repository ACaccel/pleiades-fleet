/**
 * The temporary-role claim card: the open card names role, creator,
 * expiry and holder count beside the shared `toggle_role` button; a
 * redraw re-reads the stored row and counts holders over a complete
 * member cache; the closed card has no buttons.
 */
import { MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';

import {
  closeClaimCard,
  renderClaimCard,
  renderClosedClaimCard,
  requestClaimCardRefresh,
} from '../../../../src/application/temp-role/claim-card';
import { err, ok } from '../../../../src/core/result';
import { CardRefreshCoalescer } from '../../../../src/core/scheduling';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import { echoTranslatorWithParams } from '../../../fixtures/discord/bot-fake';
import { cardButtonIds, cardText } from '../../../fixtures/discord/v2-card';
import { spyLogger } from '../../../fixtures/runtime';

const translator = echoTranslatorWithParams();
const t = (key: string, params?: Record<string, unknown>) =>
  translator.t(key, params as Record<string, string>);

const doc = {
  role_id: 'role-1',
  channel_id: 'chan-1',
  message_id: 'msg-1',
  creator_id: 'creator',
  role_name: '🔔 News',
  expires_at: 1_800_000_000_000,
};

const setup = (
  options: { cached: number; total: number; found?: unknown } = { cached: 3, total: 3 },
) => {
  const edit = vi.fn().mockResolvedValue(undefined);
  const fetchMembers = vi.fn().mockResolvedValue(undefined);
  const guild = {
    id: 'g1',
    memberCount: options.total,
    members: { cache: { size: options.cached }, fetch: fetchMembers },
    roles: { cache: new Map([['role-1', { members: { size: 2 } }]]) },
    channels: {
      cache: new Map([
        ['chan-1', { isTextBased: () => true, messages: { fetch: async () => ({ edit }) } }],
      ]),
    },
  };
  const logger = spyLogger();
  const error = logger.error;
  const deps = {
    client: { guilds: { cache: new Map([['g1', guild]]) }, channels: { fetch: vi.fn() } },
    registry: {
      getRepos: () => ({
        tempRole: { findByRoleId: vi.fn().mockResolvedValue(options.found ?? ok(doc)) },
      }),
    },
    logger,
    translator,
    cardRefresher: new CardRefreshCoalescer({ intervalMs: 0 }),
  } as unknown as Parameters<typeof requestClaimCardRefresh>[0];
  return { deps, guild, edit, fetchMembers, error };
};

const settled = async (deps: Parameters<typeof requestClaimCardRefresh>[0]) => {
  // Let the coalescer run the queued redraw.
  await deps.cardRefresher.settle('temp-role-card:role-1', async () => undefined);
};

describe('temporary-role claim card', () => {
  it('shows role, creator, expiry and holders beside the toggle button', () => {
    const card = renderClaimCard(t, {
      roleId: 'role-1',
      creatorId: 'creator',
      expiresAt: doc.expires_at,
      holders: 4,
    });

    const text = cardText(card);
    expect(text).toContain('replies:temp_role.card_title:{"role":"<@&role-1>"}');
    expect(text).toContain('replies:temp_role.card_creator:{"creator":"<@creator>"}');
    expect(text).toContain('"relative":"<t:1800000000:R>"');
    expect(text).toContain('replies:temp_role.card_holders:{"count":4}');
    expect(cardButtonIds(card)).toEqual(['toggle_role|role-1']);
  });

  it('closes without buttons, naming the expired or cancelled role', () => {
    const card = renderClosedClaimCard(t, '🔔 News', 'cancelled');

    expect(cardText(card)).toBe('replies:temp_role.cancelled:{"role":"🔔 News"}');
    expect(cardButtonIds(card)).toEqual([]);
  });

  it('redraws the stored card with the current holder count', async () => {
    const { deps, edit, fetchMembers } = setup();

    requestClaimCardRefresh(deps, 'g1', 'role-1');
    await settled(deps);

    expect(fetchMembers).not.toHaveBeenCalled();
    const body = edit.mock.calls[0]?.[0] as {
      content: string;
      flags: number;
      components: unknown[];
    };
    expect(body).toMatchObject({ content: '', flags: MessageFlags.IsComponentsV2 });
    expect(cardText(body.components)).toContain('card_holders:{"count":2}');
  });

  it('fills an incomplete member cache before counting', async () => {
    const { deps, fetchMembers, edit } = setup({ cached: 1, total: 3 });

    requestClaimCardRefresh(deps, 'g1', 'role-1');
    await settled(deps);

    expect(fetchMembers).toHaveBeenCalledTimes(1);
    expect(edit).toHaveBeenCalledTimes(1);
  });

  it('skips a role whose row is gone and logs a failed lookup', async () => {
    const gone = setup({ cached: 1, total: 1, found: ok(undefined) });
    requestClaimCardRefresh(gone.deps, 'g1', 'role-1');
    await settled(gone.deps);
    expect(gone.edit).not.toHaveBeenCalled();

    const failing = setup({
      cached: 1,
      total: 1,
      found: err(databaseErrorFrom(new Error('down'), { operation: 't' })),
    });
    requestClaimCardRefresh(failing.deps, 'g1', 'role-1');
    await settled(failing.deps);
    expect(failing.edit).not.toHaveBeenCalled();
    expect(failing.error).toHaveBeenCalled();
  });

  it('settles the closed card as the last edit and logs a failed edit', async () => {
    const { deps, guild, edit, error } = setup();
    edit.mockRejectedValueOnce(new Error('gone'));

    await closeClaimCard(deps, guild as never, doc as never, 'expired');

    expect(edit).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
  });
});
