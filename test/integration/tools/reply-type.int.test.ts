/**
 * The one-off reply-type migration: a dry run counts without writing, the
 * applied run turns every `[*]` entry into a random entry without input,
 * leaves other entries alone, and a rerun finds nothing.
 */
import { describe, expect, it } from 'vitest';

import { convertGuildReplies, guildDatabaseNames } from '../../../tools/migration/reply-type';
import { withFreshConnection } from '../helpers/mongo';

describe('reply-type migration', () => {
  it('selects guild databases only', () => {
    expect(
      guildDatabaseNames(['admin', '123456789012345678', 'local', 'it_abc', '98765432109876543']),
    ).toEqual(['123456789012345678', '98765432109876543']);
  });

  it('counts on a dry run, converts once applied and is idempotent', async () => {
    await withFreshConnection(async (connection) => {
      const replies = connection.db!.collection('replies');
      await replies.insertMany([
        { input: '[*]', reply: 'boo', created_by: 'u' },
        { input: '[*]', reply: 'hey' },
        { input: 'hi', reply: 'hello' },
        { type: 'random', reply: 'already' },
      ]);

      expect(await convertGuildReplies(connection.db!, false)).toBe(2);
      expect(await replies.countDocuments({ input: '[*]' })).toBe(2);

      expect(await convertGuildReplies(connection.db!, true)).toBe(2);
      const converted = await replies.find({ reply: { $in: ['boo', 'hey'] } }).toArray();
      expect(converted.map(({ type, input }) => ({ type, input }))).toEqual([
        { type: 'random', input: undefined },
        { type: 'random', input: undefined },
      ]);
      expect(await replies.findOne({ reply: 'hello' })).toMatchObject({ input: 'hi' });
      expect(await replies.findOne({ reply: 'hello' })).not.toHaveProperty('type');
      expect(await replies.countDocuments({ type: 'random' })).toBe(3);

      expect(await convertGuildReplies(connection.db!, true)).toBe(0);
    });
  });

  it('treats a database without replies as nothing to convert', async () => {
    await withFreshConnection(async (connection) => {
      expect(await convertGuildReplies(connection.db!, false)).toBe(0);
      expect(await convertGuildReplies(connection.db!, true)).toBe(0);
    });
  });
});
