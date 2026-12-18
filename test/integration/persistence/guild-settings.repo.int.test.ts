import { describe, expect, it } from 'vitest';
import {
  FEATURES,
  GUILD_SETTINGS_SCHEMA_VERSION,
  UPGRADABLE_GUILD_SETTINGS_VERSIONS,
  defaultGuildSettings,
  type GuildSettingsSnapshot,
  type OperatorCapabilities,
} from '../../../src/core/guild-settings';
import { asGuildId } from '../../../src/core/ids';
import { unwrap } from '../../../src/core/result';
import { StaticConnectionManager } from '../../helpers/static-connection-manager';
import { MongoGuildSettingsRepo } from '../../../src/persistence/repositories/guild-settings.repo';
import { withFreshConnection } from '../helpers/mongo';
const guildId = '200000000000000001';
const botId = '100000000000000001';
const caps: OperatorCapabilities = {
  features: Object.fromEntries(FEATURES.map((feature) => [feature, true])) as Record<
    (typeof FEATURES)[number],
    boolean
  >,
  socialProviders: ['x'],
  maxRandomProbability: 0.05,
  minCooldownSeconds: 2,
  maxPreviewUrls: 5,
};
const OLDEST_UPGRADABLE = Math.min(...UPGRADABLE_GUILD_SETTINGS_VERSIONS);
const seed = (bot = botId): GuildSettingsSnapshot => ({
  botId: bot,
  guildId,
  revision: 0,
  settings: defaultGuildSettings(caps),
  audit: [],
  lastOperationId: 'seed',
});
describe('MongoGuildSettingsRepo', () => {
  it('loads and saves a current record still carrying the retired random_restaurant preference', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(asGuildId(guildId));
      const repo = new MongoGuildSettingsRepo(guild);
      unwrap(await repo.seed(seed()));
      await guild.models.GuildSettings.collection.updateOne(
        { botId, guildId },
        {
          $set: {
            'settings.entertainment.random_restaurant': { enabled: false, cooldownSeconds: 30 },
            'settings.entertainment.gay.cooldownSeconds': 12,
          },
        },
      );

      const loaded = unwrap(await repo.find(botId, guildId));
      expect(loaded?.schemaVersion).toBe(GUILD_SETTINGS_SCHEMA_VERSION);
      expect(loaded?.settings.entertainment).not.toHaveProperty('random_restaurant');
      expect(loaded?.settings.entertainment.gay.cooldownSeconds).toBe(12);

      const saved = unwrap(
        await repo.compareAndSwap(botId, guildId, 0, loaded!.settings, {
          operationId: 'after-retirement',
          revision: 1,
          userId: '500000000000000001',
          at: 9,
          paths: [],
        }),
      );
      expect(saved?.revision).toBe(1);
      const stored = await guild.models.GuildSettings.findOne({ botId, guildId }).lean().exec();
      expect(stored?.settings.entertainment).not.toHaveProperty('random_restaurant');
    });
  });
  it('rejects malformed settings without changing the committed revision', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoGuildSettingsRepo(
        await new StaticConnectionManager(connection).getConnection(asGuildId(guildId)),
      );
      const initial = unwrap(await repo.seed(seed()));
      const invalid = defaultGuildSettings(caps);
      invalid.autoReply.probability = 2;
      const result = await repo.compareAndSwap(botId, guildId, 0, invalid, {
        operationId: 'invalid',
        revision: 1,
        userId: '500000000000000001',
        at: 5,
        paths: ['autoReply.probability'],
      });
      expect(result.ok).toBe(false);
      const after = unwrap(await repo.find(botId, guildId));
      expect(after?.revision).toBe(0);
      expect(after?.schemaVersion).toBe(GUILD_SETTINGS_SCHEMA_VERSION);
      expect(after?.updatedAt).toBe(initial.updatedAt);
      expect(after?.updatedBy).toBeNull();
    });
  });

  it('refuses to apply a document using an unsupported future schema version', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(asGuildId(guildId));
      const repo = new MongoGuildSettingsRepo(guild);
      unwrap(await repo.seed(seed()));
      await guild.models.GuildSettings.collection.updateOne(
        { botId, guildId },
        { $set: { schemaVersion: GUILD_SETTINGS_SCHEMA_VERSION + 1 } },
      );
      const result = await repo.find(botId, guildId);
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect((result.error.cause as Error).message).toContain('newer than this release reads');
      const write = await repo.compareAndSwap(botId, guildId, 0, defaultGuildSettings(caps), {
        operationId: 'unsupported',
        revision: 1,
        userId: '500000000000000001',
        at: 0,
        paths: [],
      });
      expect(write.ok).toBe(false);
      expect(
        (await guild.models.GuildSettings.findOne({ botId, guildId }).lean().exec())?.revision,
      ).toBe(0);
    });
  });
  /**
   * A stored version 10 record: no personas, rotation or `/change_avatar`
   * switch, and the thread vote ban length in hours.
   */
  const installV10 = async (
    guild: Awaited<ReturnType<StaticConnectionManager['getConnection']>>,
  ) => {
    const repo = new MongoGuildSettingsRepo(guild);
    unwrap(await repo.seed(seed()));
    await guild.models.GuildSettings.collection.updateOne(
      { botId, guildId },
      {
        $set: {
          schemaVersion: 10,
          revision: 4,
          lastOperationId: 'previous',
          audit: [
            {
              operationId: 'previous',
              revision: 4,
              userId: '500000000000000001',
              at: 1,
              paths: [],
            },
          ],
          'settings.entertainment.gay.enabled': false,
          'settings.threadVote.banDurationHours': 36,
        },
        $unset: {
          'settings.threadVote.banDurationSeconds': '',
          'settings.personas': '',
          'settings.profileRotation': '',
          'settings.entertainment.change_avatar': '',
        },
      },
    );
    return repo;
  };
  it('upgrades a version 10 record on read, keeping its revision, history and choices', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(asGuildId(guildId));
      const repo = await installV10(guild);

      const upgraded = unwrap(await repo.find(botId, guildId));
      expect(upgraded).toMatchObject({
        schemaVersion: GUILD_SETTINGS_SCHEMA_VERSION,
        revision: 4,
        lastOperationId: 'previous',
        audit: [{ operationId: 'previous' }],
      });
      expect(upgraded?.settings.entertainment.change_avatar).toEqual({
        enabled: true,
        cooldownSeconds: 0,
      });
      expect(upgraded?.settings.entertainment.gay.enabled).toBe(false);
      expect(upgraded?.settings.personas).toEqual({ cooldownMinutes: 10, items: [] });
      expect(upgraded?.settings.profileRotation).toMatchObject({ enabled: false, profiles: [] });
      expect(upgraded?.settings.threadVote).toMatchObject({ banDurationSeconds: 129_600 });
      expect(upgraded?.settings.threadVote).not.toHaveProperty('banDurationHours');

      // A manager's later opt-out sticks: the switch is added by the upgrade only.
      const optedOut = structuredClone(upgraded!.settings);
      optedOut.entertainment.change_avatar.enabled = false;
      unwrap(
        await repo.compareAndSwap(botId, guildId, 4, optedOut, {
          operationId: 'opt-out',
          revision: 5,
          userId: '500000000000000001',
          at: 2,
          paths: ['entertainment.change_avatar.enabled'],
        }),
      );
      const restarted = new MongoGuildSettingsRepo(guild);
      expect(
        unwrap(await restarted.find(botId, guildId))?.settings.entertainment.change_avatar.enabled,
      ).toBe(false);
    });
  });
  it('does not overwrite an edit when concurrent readers upgrade the same version 10 revision', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(asGuildId(guildId));
      const repo = await installV10(guild);
      const settings = defaultGuildSettings(caps);
      settings.general = { language: 'en', timeZone: 'Europe/London' };
      const [, , edit] = await Promise.all([
        repo.find(botId, guildId),
        repo.find(botId, guildId),
        repo.compareAndSwap(botId, guildId, 4, settings, {
          operationId: 'editor',
          revision: 5,
          userId: '500000000000000001',
          at: 3,
          paths: ['general.language', 'general.timeZone'],
        }),
      ]);
      expect(unwrap(edit)?.revision).toBe(5);
      const after = unwrap(await repo.find(botId, guildId));
      expect(after?.settings.general).toEqual({ language: 'en', timeZone: 'Europe/London' });
      expect(after?.audit.map((audit) => audit.operationId)).toEqual(['previous', 'editor']);
    });
  });
  it('refuses a record stored under a schema version this release no longer upgrades', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(asGuildId(guildId));
      const repo = new MongoGuildSettingsRepo(guild);
      unwrap(await repo.seed(seed()));
      await guild.models.GuildSettings.collection.updateOne(
        { botId, guildId },
        { $set: { schemaVersion: OLDEST_UPGRADABLE - 1, revision: 4 } },
      );
      const result = await repo.find(botId, guildId);
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect((result.error.cause as Error).message).toContain(
          `schema version ${String(OLDEST_UPGRADABLE - 1)} is older than this release upgrades`,
        );
      const stored = await guild.models.GuildSettings.findOne({ botId, guildId }).lean().exec();
      expect(stored).toMatchObject({
        schemaVersion: OLDEST_UPGRADABLE - 1,
        revision: 4,
      });
    });
  });
  it('isolates applications, preserves explicit clears, and rejects competing revisions atomically', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoGuildSettingsRepo(
        await new StaticConnectionManager(connection).getConnection(asGuildId(guildId)),
      );
      await Promise.all([repo.seed(seed()), repo.seed(seed())]);
      unwrap(await repo.seed(seed('100000000000000002')));
      const settings = defaultGuildSettings(caps);
      settings.channels.debug = null;
      settings.autoReply.dice = false;
      const writes = await Promise.all(
        ['one', 'two'].map((operationId) =>
          repo.compareAndSwap(botId, guildId, 0, settings, {
            operationId,
            revision: 1,
            userId: '500000000000000001',
            at: 0,
            paths: ['autoReply.dice'],
          }),
        ),
      );
      expect(writes.filter((result) => unwrap(result) !== undefined)).toHaveLength(1);
      expect(unwrap(await repo.find(botId, guildId))?.revision).toBe(1);
      expect(unwrap(await repo.find('100000000000000002', guildId))?.revision).toBe(0);
      const reSeed = unwrap(await repo.seed(seed()));
      expect(reSeed.settings.autoReply.dice).toBe(false);
      expect(reSeed.settings.channels.debug).toBeNull();
    });
  });
  it.each(['original', 'fence'] as const)(
    'revision fencing preserves the %s winner against the late write',
    async (winner) => {
      await withFreshConnection(async (connection) => {
        const repo = new MongoGuildSettingsRepo(
          await new StaticConnectionManager(connection).getConnection(asGuildId(guildId)),
        );
        const committed = unwrap(await repo.seed(seed()));
        const changed = defaultGuildSettings(caps);
        changed.autoReply.dice = false;
        const writeOriginal = () =>
          repo.compareAndSwap(botId, guildId, 0, changed, {
            operationId: 'original',
            revision: 1,
            userId: '500000000000000001',
            at: 0,
            paths: ['autoReply.dice'],
          });
        const writeFence = () =>
          repo.compareAndSwap(botId, guildId, 0, committed.settings, {
            operationId: 'fence',
            revision: 1,
            userId: '500000000000000001',
            at: 0,
            paths: [],
          });
        const first = winner === 'original' ? writeOriginal : writeFence;
        const late = winner === 'original' ? writeFence : writeOriginal;
        expect(unwrap(await first())?.lastOperationId).toBe(winner);
        expect(unwrap(await late())).toBeUndefined();
        const after = unwrap(await repo.find(botId, guildId));
        expect(after?.revision).toBe(1);
        expect(after?.settings.autoReply.dice).toBe(winner === 'fence');
        expect(after?.audit).toHaveLength(1);
        expect(after?.audit[0]?.paths).toEqual(winner === 'fence' ? [] : ['autoReply.dice']);
      });
    },
  );
  it('bounds audit history and never reapplies a persisted operation', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoGuildSettingsRepo(
        await new StaticConnectionManager(connection).getConnection(asGuildId(guildId)),
      );
      unwrap(await repo.seed(seed()));
      const settings = defaultGuildSettings(caps);
      for (let index = 0; index < 55; index++) {
        unwrap(
          await repo.compareAndSwap(botId, guildId, index, settings, {
            operationId: `operation-${index}`,
            revision: index + 1,
            userId: '500000000000000001',
            at: index,
            paths: ['autoReply.dice'],
          }),
        );
      }
      const snapshot = unwrap(await repo.find(botId, guildId));
      expect(snapshot?.audit).toHaveLength(50);
      expect(snapshot?.audit[0]?.operationId).toBe('operation-5');
      expect(
        unwrap(
          await repo.compareAndSwap(botId, guildId, 55, settings, {
            operationId: 'operation-54',
            revision: 56,
            userId: '500000000000000001',
            at: 0,
            paths: [],
          }),
        ),
      ).toBeUndefined();
      expect(unwrap(await repo.find(botId, guildId))?.revision).toBe(55);
    });
  });

  it('answers undefined for a guild that was never seeded and refuses a swap against it', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoGuildSettingsRepo(
        await new StaticConnectionManager(connection).getConnection(asGuildId(guildId)),
      );
      expect(unwrap(await repo.find(botId, guildId))).toBeUndefined();
      const swap = await repo.compareAndSwap(botId, guildId, 0, defaultGuildSettings(caps), {
        operationId: 'orphan',
        revision: 1,
        userId: '500000000000000001',
        at: 0,
        paths: [],
      });
      expect(unwrap(swap)).toBeUndefined();
      expect(unwrap(await repo.find(botId, guildId))).toBeUndefined();
    });
  });

  it('rejects an audit entry that does not follow the expected revision', async () => {
    await withFreshConnection(async (connection) => {
      const repo = new MongoGuildSettingsRepo(
        await new StaticConnectionManager(connection).getConnection(asGuildId(guildId)),
      );
      unwrap(await repo.seed(seed()));
      const result = await repo.compareAndSwap(botId, guildId, 0, defaultGuildSettings(caps), {
        operationId: 'skips-ahead',
        revision: 2,
        userId: '500000000000000001',
        at: 0,
        paths: [],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect((result.error.cause as Error).message).toBe('Invalid audit revision');
      const after = unwrap(await repo.find(botId, guildId));
      expect(after).toMatchObject({ revision: 0, lastOperationId: 'seed', audit: [] });
    });
  });

  it('reads a record that predates the update timestamp and author as untouched', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(asGuildId(guildId));
      const repo = new MongoGuildSettingsRepo(guild);
      unwrap(await repo.seed(seed()));
      await guild.models.GuildSettings.collection.updateOne(
        { botId, guildId },
        { $unset: { updatedAt: '', updatedBy: '' } },
      );
      const loaded = unwrap(await repo.find(botId, guildId));
      expect(loaded).toMatchObject({ updatedAt: 0, updatedBy: null });
    });
  });

  it('returns the existing record when a seed arrives for a guild that already has one', async () => {
    await withFreshConnection(async (connection) => {
      const guild = await new StaticConnectionManager(connection).getConnection(asGuildId(guildId));
      const repo = new MongoGuildSettingsRepo(guild);
      const first = unwrap(await repo.seed(seed()));
      const customised = defaultGuildSettings(caps);
      customised.autoReply.dice = false;
      const second = unwrap(await repo.seed({ ...seed(), settings: customised }));
      expect(second.settings.autoReply.dice).toBe(first.settings.autoReply.dice);
      expect(second.revision).toBe(0);
    });
  });
});
