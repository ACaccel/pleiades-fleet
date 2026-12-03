import { describe, expect, it } from 'vitest';
import { normalizeMessage } from '../../../../src/core/archive/normalize';
import {
  ArchivePolicySchema,
  INTERACTION_RECORD_EXCLUDED_FIELDS,
  applyPolicyDecision,
  evaluatePolicy,
  policyIgnoresContent,
} from '../../../../src/core/archive/policy';
import type { ArchiveSnapshot } from '../../../../src/core/archive/types';

const context = { observedAt: 1_700_000_000_000 };
const bot = { id: '4', username: 'app', bot: true };
const base = { id: '3', channel_id: '2', timestamp: '2023-11-14T22:13:20.000Z', content: 'hello' };
const botMessage = (extra: Record<string, unknown> = {}): ArchiveSnapshot =>
  normalizeMessage({ ...base, author: bot, ...extra }, context);
const policyWith = (rule: Record<string, unknown>) =>
  ArchivePolicySchema.parse({ guildIds: ['1'], bots: [{ ruleId: 'r', sourceId: '4', ...rule }] });
const admitted = (
  snapshot: Partial<ArchiveSnapshot>,
  rule: Record<string, unknown>,
  location = { guildId: '1' } as { guildId: string; parentId?: string },
): boolean => evaluatePolicy(snapshot, policyWith(rule), location).admitted;

describe('archive rule scope matching', () => {
  it('only applies a rule to the guilds it names', () => {
    expect(admitted(botMessage(), { guildIds: ['1'] })).toBe(true);
    expect(admitted(botMessage(), { guildIds: ['9'] })).toBe(false);
  });

  it('matches channel scope against the message channel or the parent', () => {
    expect(admitted(botMessage(), { channelIds: ['2'] })).toBe(true);
    expect(admitted(botMessage(), { channelIds: ['20'] }, { guildId: '1', parentId: '20' })).toBe(
      true,
    );
    expect(admitted(botMessage(), { channelIds: ['20'] })).toBe(false);
    // A snapshot without a channel never matches the empty fallback of a real ID.
    expect(admitted({ author: bot }, { channelIds: ['2'] })).toBe(false);
  });

  it('matches parent scope only for messages posted under that parent', () => {
    expect(admitted(botMessage(), { parentIds: ['20'] }, { guildId: '1', parentId: '20' })).toBe(
      true,
    );
    expect(admitted(botMessage(), { parentIds: ['20'] }, { guildId: '1', parentId: '21' })).toBe(
      false,
    );
    expect(admitted(botMessage(), { parentIds: ['20'] })).toBe(false);
  });

  it('matches the application that sent the message', () => {
    expect(admitted(botMessage({ application_id: '51' }), { applicationIds: ['51'] })).toBe(true);
    expect(admitted(botMessage({ application_id: '52' }), { applicationIds: ['51'] })).toBe(false);
    expect(admitted(botMessage(), { applicationIds: ['51'] })).toBe(false);
  });

  it('matches the message type, treating an unknown type as no match', () => {
    expect(admitted(botMessage({ type: 19 }), { messageTypes: [0, 19] })).toBe(true);
    expect(admitted(botMessage({ type: 7 }), { messageTypes: [0, 19] })).toBe(false);
    expect(admitted(botMessage(), { messageTypes: [0] })).toBe(false);
  });

  it('matches message content by substring and never without content', () => {
    expect(admitted(botMessage({ content: 'big spam here' }), { contains: 'spam' })).toBe(true);
    expect(admitted(botMessage({ content: 'fine' }), { contains: 'spam' })).toBe(false);
    expect(admitted({ author: bot, channelId: '2' }, { contains: 'spam' })).toBe(false);
  });

  it('requires every named structure to be present and non-empty', () => {
    const structure = { structures: ['attachments', 'embeds'] };
    const withBoth = botMessage({ attachments: [{ id: '5' }], embeds: [{ title: 't' }] });
    expect(admitted(withBoth, structure)).toBe(true);
    expect(admitted(botMessage({ attachments: [{ id: '5' }], embeds: [] }), structure)).toBe(false);
    expect(admitted(botMessage({ attachments: [{ id: '5' }] }), structure)).toBe(false);
    // A poll counts as present unless it is null or unobserved.
    expect(
      admitted(botMessage({ poll: { question: { text: 'q' } } }), { structures: ['poll'] }),
    ).toBe(true);
    expect(admitted(botMessage({ poll: null }), { structures: ['poll'] })).toBe(false);
  });
});

describe('archive policy decisions on partial observations', () => {
  it('matches webhook rules by webhook ID even when the author is unknown', () => {
    const noAuthorId = normalizeMessage({ ...base, webhook_id: '9' }, context);
    const policy = ArchivePolicySchema.parse({
      guildIds: ['1'],
      webhooks: [{ ruleId: 'hook', sourceId: '9', action: 'exclude' }],
    });
    expect(evaluatePolicy(noAuthorId, policy, { guildId: '1' })).toMatchObject({
      admitted: false,
      reason: 'rule-exclude',
      ruleId: 'hook',
    });
    expect(policyIgnoresContent(noAuthorId, policy)).toBe(false);
  });

  it('keeps only the fields an interaction record has when others are absent', () => {
    const snapshot = normalizeMessage(
      { id: '3', channel_id: '2', author: bot, interaction_metadata: { id: '9' } },
      context,
    );
    const decision = evaluatePolicy(snapshot, ArchivePolicySchema.parse({ guildIds: ['1'] }), {
      guildId: '1',
    });
    expect(decision.reason).toBe('interaction-record');
    if (!decision.admitted) throw new Error('expected admission');
    const record = applyPolicyDecision(snapshot, decision);
    expect(record).toEqual({
      _id: '3',
      schemaVersion: 3,
      channelId: '2',
      createdTimestamp: snapshot.createdTimestamp,
      observedAt: context.observedAt,
      author: snapshot.author,
      interactionMetadata: { id: '9' },
      excludedFields: [...INTERACTION_RECORD_EXCLUDED_FIELDS],
      policy: { version: '1', reason: 'interaction-record' },
    });
  });

  it('keeps the application and message type of an interaction record when present', () => {
    const snapshot = botMessage({
      application_id: '51',
      type: 20,
      interaction_metadata: { id: '9' },
    });
    const decision = evaluatePolicy(snapshot, ArchivePolicySchema.parse({ guildIds: ['1'] }), {
      guildId: '1',
    });
    if (!decision.admitted) throw new Error('expected admission');
    expect(applyPolicyDecision(snapshot, decision)).toMatchObject({
      applicationId: '51',
      type: 20,
    });
  });
});
