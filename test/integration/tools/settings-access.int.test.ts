/**
 * The one-off settings tools' raw access: reads leave the database as they
 * found it, and writes are revision compare-and-swaps with an audit entry.
 */
import mongoose from 'mongoose';
import { afterEach, describe, expect, it } from 'vitest';

import {
  FEATURES,
  defaultGuildSettings,
  type OperatorCapabilities,
} from '../../../src/core/guild-settings';
import { openSettingsAccess } from '../../../tools/migration/one-off/settings-access';
import { integrationMongoBaseUri, uniqueGuildId } from '../helpers/mongo';

const BOT = '100000000000000001';
const capabilities: OperatorCapabilities = {
  features: Object.fromEntries(FEATURES.map((feature) => [feature, false])) as Record<
    (typeof FEATURES)[number],
    boolean
  >,
  socialProviders: [],
  maxRandomProbability: 1,
  minCooldownSeconds: 0,
  maxPreviewUrls: 5,
};

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A guild database with one stored settings document, or none. */
const guildDatabase = async (seed: boolean) => {
  const guildId = uniqueGuildId();
  const connection = await mongoose
    .createConnection(integrationMongoBaseUri(), { dbName: guildId })
    .asPromise();
  cleanups.push(async () => {
    await connection.dropDatabase();
    await connection.close();
  });
  if (seed)
    await connection.collection('guildsettings').insertOne({
      schemaVersion: 10,
      updatedAt: 0,
      updatedBy: null,
      botId: BOT,
      guildId,
      revision: 3,
      settings: defaultGuildSettings(capabilities),
      audit: [],
      lastOperationId: 'seed',
    });
  return { guildId, connection };
};

const open = async () => {
  const access = await openSettingsAccess(integrationMongoBaseUri(), BOT);
  cleanups.push(() => access.close());
  return access;
};

describe('openSettingsAccess', () => {
  it('reads a document as stored without creating collections or indexes', async () => {
    const empty = await guildDatabase(false);
    const access = await open();

    expect(await access.read(empty.guildId)).toBeUndefined();
    expect(await empty.connection.db!.listCollections().toArray()).toEqual([]);

    const seeded = await guildDatabase(true);
    const stored = await access.read(seeded.guildId);
    expect(stored).toMatchObject({ schemaVersion: 10, revision: 3, lastOperationId: 'seed' });
    expect(await seeded.connection.collection('guildsettings').indexes()).toHaveLength(1);
  });

  it('writes leaf paths with an audit entry, keeping the schema version', async () => {
    const { guildId, connection } = await guildDatabase(true);
    const access = await open();
    const stored = (await access.read(guildId))!;

    const fields = {
      'earthquake.channelId': '200000000000000001',
      'earthquake.alertsEnabled': true,
    };
    expect(await access.write(guildId, stored, fields, 'test-op')).toBe(true);

    const document = await connection.collection('guildsettings').findOne({ guildId });
    expect(document).toMatchObject({
      schemaVersion: 10,
      revision: 4,
      updatedBy: BOT,
      settings: { earthquake: { channelId: '200000000000000001', alertsEnabled: true } },
      audit: [{ revision: 4, userId: BOT, paths: Object.keys(fields) }],
    });
    expect(document?.lastOperationId).toMatch(/^test-op-/);
  });

  it('refuses a write over a newer revision and an invalid value', async () => {
    const { guildId } = await guildDatabase(true);
    const access = await open();
    const stored = (await access.read(guildId))!;
    expect(await access.write(guildId, stored, { 'earthquake.roleId': null }, 'first')).toBe(true);

    expect(await access.write(guildId, stored, { 'earthquake.roleId': null }, 'stale')).toBe(false);
    const latest = (await access.read(guildId))!;
    await expect(
      access.write(guildId, latest, { 'moderationVote.threshold': 1 }, 'invalid'),
    ).rejects.toThrow();
  });
});
