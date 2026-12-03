import { describe, expect, it, vi } from 'vitest';
import {
  GuildSettingsService,
  type GuildSettingsActorIdentity,
} from '../../../../src/application/guild-settings/service';
import { GuildSettingsSessions } from '../../../../src/application/guild-settings/session';
import {
  FEATURES,
  GuildSettingsError,
  cloneSettings,
  defaultGuildSettings,
  type GuildSettings,
  type GuildSettingsActor,
  type OperatorCapabilities,
} from '../../../../src/core/guild-settings';
import { err, ok } from '../../../../src/core/result';
import { MemoryRepo, databaseError } from '../../../fixtures/guild-settings-repo';

const botId = '100000000000000001';
const guildId = '200000000000000001';
const otherGuild = '200000000000000002';
const roleId = '300000000000000001';
const channelId = '400000000000000001';
const actor: GuildSettingsActor = {
  botId,
  guildId,
  userId: '500000000000000001',
  manager: true,
  roleIds: [],
};
const caps: OperatorCapabilities = {
  features: Object.fromEntries(FEATURES.map((feature) => [feature, true])) as Record<
    (typeof FEATURES)[number],
    boolean
  >,
  socialProviders: ['x', 'pixiv'],
  maxRandomProbability: 0.05,
  minCooldownSeconds: 2,
  maxPreviewUrls: 5,
};
const setup = async (
  repo = new MemoryRepo(),
  guilds: readonly string[] = [guildId],
  now?: () => number,
  capabilities: OperatorCapabilities = caps,
) => {
  const service = new GuildSettingsService({
    botId,
    repo: () => repo,
    capabilities,
    ...(now ? { now } : {}),
  });
  await service.initialize(guilds);
  return { repo, service };
};

type RecoveryAuthorityState = 'active' | 'revoked' | 'left' | 'network' | 'spoof';
const setupPendingAuthority = async () => {
  const repo = new MemoryRepo();
  const editor: GuildSettingsActor = {
    ...actor,
    userId: '500000000000000002',
    manager: false,
    roleIds: [roleId],
  };
  let authority: RecoveryAuthorityState = 'active';
  let resourceDenied = false;
  const resolveActor = vi.fn(
    async (identity: GuildSettingsActorIdentity): Promise<GuildSettingsActor> => {
      if (identity.userId === actor.userId) return actor;
      if (authority === 'network') throw new Error('Membership request timed out');
      if (authority === 'left') throw new GuildSettingsError('forbidden');
      if (authority === 'spoof') return { ...editor, userId: actor.userId };
      return authority === 'revoked' ? { ...editor, roleIds: [] } : editor;
    },
  );
  const validateResources = vi.fn(async () => {
    if (resourceDenied) throw new GuildSettingsError('forbidden');
  });
  const service = new GuildSettingsService({
    botId,
    capabilities: caps,
    repo: () => repo,
    resolveActor,
    validateResources,
  });
  await service.initialize([guildId]);
  const manager = await service.open(actor);
  manager.draft.access = { mode: 'roles', roleIds: [roleId], categories: ['auto_reply'] };
  await service.save(manager.id, actor);
  const session = await service.open(editor);
  session.draft.autoReply.dice = false;
  let original: Parameters<MemoryRepo['compareAndSwap']> | undefined;
  vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async (...args) => {
    original = args;
    repo.readsFail = true;
    return err(databaseError());
  });
  await expect(service.save(session.id, editor)).rejects.toMatchObject({ code: 'pending' });
  repo.readsFail = false;
  return {
    service,
    repo,
    session,
    editor,
    resolveActor,
    validateResources,
    original: original!,
    setAuthority: (state: RecoveryAuthorityState) => {
      authority = state;
    },
    denyResources: () => {
      resourceDenied = true;
    },
  };
};

describe('GuildSettingsService', () => {
  it('seeds safe defaults for every guild without stored settings and keeps them after restart', async () => {
    const first = await setup();
    expect(first.service.isEnabled(guildId, 'auto_reply')).toBe(false);
    await first.service.ensureGuild(otherGuild);
    expect(first.service.isEnabled(otherGuild, 'auto_reply')).toBe(false);
    const restarted = await setup(first.repo, [guildId, otherGuild]);
    expect(restarted.service.get(guildId)?.revision).toBe(0);
    expect(restarted.service.get(otherGuild)?.revision).toBe(0);
  });
  it('attempts every guild even when one hydration fails', async () => {
    const repo = new MemoryRepo();
    const reads = vi
      .spyOn(repo, 'find')
      .mockImplementation(async (bot, guild) =>
        guild === guildId ? err(databaseError()) : MemoryRepo.prototype.find.call(repo, bot, guild),
      );
    const service = new GuildSettingsService({
      botId,
      repo: () => repo,
      capabilities: caps,
    });
    await expect(service.initialize([guildId, otherGuild])).rejects.toMatchObject({
      code: 'unavailable',
    });
    expect(service.initialized).toBe(true);
    expect(reads.mock.calls.map((call) => call[1])).toEqual([guildId, otherGuild]);
    expect(service.get(guildId)).toBeUndefined();
    expect(service.get(otherGuild)?.revision).toBe(0);
  });
  it('rejects joins before initialization', async () => {
    const repo = new MemoryRepo();
    const service = new GuildSettingsService({
      botId,
      repo: () => repo,
      capabilities: caps,
    });
    await expect(service.ensureGuild(guildId)).rejects.toMatchObject({ code: 'unavailable' });
    expect(repo.documents.size).toBe(0);
  });
  it('keeps drafts separate, freezes runtime snapshots, and isolates guilds', async () => {
    const { service } = await setup();
    await service.ensureGuild(otherGuild);
    const session = await service.open(actor);
    const draft = cloneSettings(session.draft);
    draft.features.auto_reply.enabled = true;
    await service.stage(session.id, actor, draft);
    expect(service.isEnabled(guildId, 'auto_reply')).toBe(false);
    const saved = await service.save(session.id, actor);
    expect(service.isEnabled(guildId, 'auto_reply')).toBe(true);
    expect(service.get(otherGuild)?.revision).toBe(0);
    expect(Object.isFrozen(saved.settings.features.auto_reply)).toBe(true);
    expect(saved.audit[0]?.paths).toEqual(['features.auto_reply.enabled']);
  });
  it('does not regress runtime when an older hydration response arrives after a save', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    const original = service.get(guildId)!;
    let release: () => void = () => {};
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(repo, 'find').mockImplementationOnce(async () => {
      await delayed;
      return ok(original);
    });
    const hydration = service.ensureGuild(guildId);
    await Promise.resolve();
    session.draft.autoReply.dice = false;
    await service.save(session.id, actor);
    release();
    expect((await hydration).revision).toBe(1);
    expect(service.get(guildId)?.settings.autoReply.dice).toBe(false);
  });
  it('rejects stale administrator drafts instead of replacing newer settings', async () => {
    const { service } = await setup();
    const first = await service.open(actor);
    const secondActor = { ...actor, userId: '500000000000000002' };
    const second = await service.open(secondActor);
    first.draft.autoReply.dice = false;
    await service.save(first.id, actor);
    second.draft.autoReply.reactions = false;
    await expect(service.save(second.id, secondActor)).rejects.toMatchObject({ code: 'conflict' });
    expect(service.get(guildId)?.settings.autoReply.reactions).toBe(true);
  });
  it('enforces delegated categories, protected fields and current role membership', async () => {
    const { service } = await setup();
    const manager = await service.open(actor);
    manager.draft.access = {
      mode: 'roles',
      roleIds: [roleId],
      categories: ['auto_reply', 'social_preview'],
    };
    await service.save(manager.id, actor);
    const editor = { ...actor, manager: false, userId: '500000000000000002', roleIds: [roleId] };
    const session = await service.open(editor);
    const draft = cloneSettings(session.draft);
    draft.autoReply.dice = false;
    await service.stage(session.id, editor, draft);
    await service.save(session.id, editor);
    draft.channels.debug = channelId;
    await expect(service.stage(session.id, editor, draft)).rejects.toMatchObject({
      code: 'forbidden',
    });
    const protectedDraft = cloneSettings(session.draft);
    protectedDraft.socialPreview.maxUrlsPerMessage = 2;
    await expect(service.stage(session.id, editor, protectedDraft)).rejects.toMatchObject({
      code: 'forbidden',
    });
    protectedDraft.socialPreview.maxUrlsPerMessage = 1;
    protectedDraft.socialPreview.originalMessageStrategy = 'delete';
    await expect(service.stage(session.id, editor, protectedDraft)).rejects.toMatchObject({
      code: 'forbidden',
    });
    await expect(service.save(session.id, { ...editor, roleIds: [] })).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
  it('stages an incomplete manager role grant but requires roles before persistence', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    const write = vi.spyOn(repo, 'compareAndSwap');
    const incomplete = cloneSettings(session.draft);
    incomplete.access.mode = 'roles';
    await service.stage(session.id, actor, incomplete);
    expect(session.draft.access.mode).toBe('roles');
    expect(service.get(guildId)?.settings.access.mode).toBe('managers');
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'invalid' });
    expect(write).not.toHaveBeenCalled();
    const complete = cloneSettings(session.draft);
    complete.access.roleIds = [roleId];
    await service.stage(session.id, actor, complete);
    const saved = await service.save(session.id, actor);
    expect(saved.settings.access).toMatchObject({ mode: 'roles', roleIds: [roleId] });
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('delegates command preferences but protects general and moderation policies', async () => {
    const { service } = await setup();
    const manager = await service.open(actor);
    manager.draft.access = { mode: 'everyone', roleIds: [], categories: ['entertainment'] };
    await service.save(manager.id, actor);
    const editor = { ...actor, userId: '500000000000000002', manager: false };
    const session = await service.open(editor);
    const draft = cloneSettings(session.draft);
    draft.entertainment.gay = { enabled: false, cooldownSeconds: 30 };
    await service.stage(session.id, editor, draft);
    await service.save(session.id, editor);
    expect(service.get(guildId)?.settings.entertainment.gay).toEqual({
      enabled: false,
      cooldownSeconds: 30,
    });
    const general = cloneSettings(session.draft);
    general.general.language = 'en';
    await expect(service.stage(session.id, editor, general)).rejects.toMatchObject({
      code: 'forbidden',
    });
    const moderation = cloneSettings(session.draft);
    moderation.moderationVote.threshold = 10;
    await expect(service.stage(session.id, editor, moderation)).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
  it('normalizes legacy adapter payloads in private drafts and effective snapshots', async () => {
    const { service, repo } = await setup();
    const snapshot = service.get(guildId)!;
    const {
      general: _general,
      entertainment: _entertainment,
      moderationVote: _moderation,
      ...legacy
    } = snapshot.settings;
    repo.documents.set(`${botId}:${guildId}`, { ...snapshot, settings: legacy as GuildSettings });
    await service.refreshGuild(guildId);
    expect(service.get(guildId)?.settings.general).toEqual({ language: 'inherit', timeZone: null });
    const session = await service.open(actor);
    expect(session.base.general).toEqual({ language: 'inherit', timeZone: null });
    expect(session.draft.entertainment.gay).toEqual({ enabled: true, cooldownSeconds: 0 });
    expect(session.draft.moderationVote.threshold).toBe(5);
  });
  it('keeps guild locale and moderation choices across service restarts', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.general = { language: 'zh-TW', timeZone: 'Asia/Taipei' };
    session.draft.moderationVote = {
      thresholdMode: 'dynamic',
      threshold: 8,
      activeRatioPercent: 40,
      voteWindowSeconds: 90,
      durationMinutes: 3,
      voterRoleIds: [roleId],
    };
    await service.save(session.id, actor);
    const restarted = await setup(repo);
    expect(restarted.service.get(guildId)?.settings.general).toEqual({
      language: 'zh-TW',
      timeZone: 'Asia/Taipei',
    });
    expect(restarted.service.get(guildId)?.settings.moderationVote).toEqual(
      session.draft.moderationVote,
    );
  });
  it('rejects invalid IANA zones before persisting a new draft', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    const draft = cloneSettings(session.draft);
    draft.general.timeZone = 'Mars/Olympus';
    const write = vi.spyOn(repo, 'compareAndSwap');
    await expect(service.stage(session.id, actor, draft)).rejects.toMatchObject({
      code: 'invalid',
    });
    expect(write).not.toHaveBeenCalled();
  });
  it('opens everyone preferences while requiring a separate manager access save', async () => {
    const { service } = await setup();
    const manager = await service.open(actor);
    manager.draft.access = { mode: 'everyone', roleIds: [], categories: ['auto_reply'] };
    manager.draft.autoReply.dice = false;
    await expect(service.save(manager.id, actor)).rejects.toMatchObject({ code: 'invalid' });
    manager.draft.autoReply.dice = true;
    await service.save(manager.id, actor);
    const editor = { ...actor, manager: false, userId: '500000000000000002' };
    const session = await service.open(editor);
    session.draft.autoReply.dice = false;
    await service.save(session.id, editor);
    session.draft.features.moderation_vote.enabled = true;
    await expect(service.save(session.id, editor)).rejects.toMatchObject({ code: 'forbidden' });
  });
  it('reconciles lost acknowledgements using the persisted operation ID', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    repo.ambiguous = true;
    const result = await service.save(session.id, actor);
    expect(result.revision).toBe(1);
    expect(session.pending).toBe(false);
    expect(service.get(guildId)?.settings.autoReply.dice).toBe(false);
  });
  it('suspends runtime on unconfirmed outcomes, then reconciles without a second write', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    const write = vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async (...args) => {
      const result = await MemoryRepo.prototype.compareAndSwap.apply(repo, args);
      repo.readsFail = true;
      return result.ok ? err(databaseError()) : result;
    });
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'pending' });
    expect(service.isEnabled(guildId, 'auto_reply')).toBe(false);
    repo.readsFail = false;
    await service.getSession(session.id, actor);
    expect(service.get(guildId)?.revision).toBe(1);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('resolves current authority before normal saves instead of trusting the panel actor', async () => {
    const repo = new MemoryRepo();
    const resolveActor = vi.fn(async (): Promise<GuildSettingsActor> => ({
      ...actor,
      manager: false,
    }));
    const service = new GuildSettingsService({
      botId,
      capabilities: caps,
      repo: () => repo,
      resolveActor,
    });
    await service.initialize([guildId]);
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    const write = vi.spyOn(repo, 'compareAndSwap');
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'forbidden' });
    expect(resolveActor).toHaveBeenCalledWith({ botId, guildId, userId: actor.userId });
    expect(write).not.toHaveBeenCalled();
    expect(session.saving).toBe(false);
  });
  it.each(['revoked', 'left'] as const)(
    'fences an unapplied write after original actor is %s',
    async (state) => {
      const { service, repo, session, original, setAuthority } = await setupPendingAuthority();
      setAuthority(state);
      const write = vi.spyOn(repo, 'compareAndSwap');
      write.mockClear();
      const result = await service.refreshGuild(guildId);
      expect(result.revision).toBe(2);
      expect(result.settings.autoReply.dice).toBe(true);
      expect(result.audit.at(-1)?.paths).toEqual([]);
      expect(result.lastOperationId).not.toBe(original[4].operationId);
      expect(session.pending).toBe(false);
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0]?.[3].autoReply.dice).toBe(true);
      const late = await MemoryRepo.prototype.compareAndSwap.apply(repo, original);
      expect(late.ok && late.value).toBeUndefined();
      expect(repo.documents.get(`${botId}:${guildId}`)?.settings.autoReply.dice).toBe(true);
    },
  );
  it('reports forbidden to the requesting editor when cancellation succeeds', async () => {
    const { service, session, editor, setAuthority } = await setupPendingAuthority();
    setAuthority('revoked');
    await expect(service.getSession(session.id, editor)).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(session.pending).toBe(false);
    expect(service.get(guildId)?.revision).toBe(2);
    expect(service.get(guildId)?.settings.autoReply.dice).toBe(true);
  });
  it('accepts an already applied original operation without asking the revoked actor again', async () => {
    const { service, repo, original, setAuthority, resolveActor } = await setupPendingAuthority();
    await MemoryRepo.prototype.compareAndSwap.apply(repo, original);
    setAuthority('left');
    resolveActor.mockClear();
    const write = vi.spyOn(repo, 'compareAndSwap');
    write.mockClear();
    expect((await service.refreshGuild(guildId)).settings.autoReply.dice).toBe(false);
    expect(resolveActor).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
  it('accepts the original when its late write wins before the cancellation fence', async () => {
    const { service, repo, session, original, setAuthority } = await setupPendingAuthority();
    setAuthority('revoked');
    const write = vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async (...fence) => {
      await MemoryRepo.prototype.compareAndSwap.apply(repo, original);
      return MemoryRepo.prototype.compareAndSwap.apply(repo, fence);
    });
    write.mockClear();
    const result = await service.refreshGuild(guildId);
    expect(result.revision).toBe(2);
    expect(result.lastOperationId).toBe(original[4].operationId);
    expect(result.settings.autoReply.dice).toBe(false);
    expect(session.pending).toBe(false);
    expect(write.mock.calls[0]?.[4].paths).toEqual([]);
  });
  it('recognizes a cancellation fence after an unknown acknowledgement and read failure', async () => {
    const { service, repo, session, setAuthority } = await setupPendingAuthority();
    setAuthority('left');
    const write = vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async (...fence) => {
      await MemoryRepo.prototype.compareAndSwap.apply(repo, fence);
      repo.readsFail = true;
      return err(databaseError());
    });
    write.mockClear();
    await expect(service.refreshGuild(guildId)).rejects.toMatchObject({ code: 'pending' });
    expect(session.cancellationOperationId).toBeDefined();
    expect(service.get(guildId)).toBeUndefined();
    repo.readsFail = false;
    const recovered = await service.refreshGuild(guildId);
    expect(recovered.revision).toBe(2);
    expect(recovered.settings.autoReply.dice).toBe(true);
    expect(session.pending).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('keeps the operation pending during transient membership failures', async () => {
    const { service, repo, session, original, setAuthority } = await setupPendingAuthority();
    setAuthority('network');
    const write = vi.spyOn(repo, 'compareAndSwap');
    write.mockClear();
    await expect(service.refreshGuild(guildId)).rejects.toMatchObject({ code: 'pending' });
    expect(session.pending).toBe(true);
    expect(session.cancellationOperationId).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    setAuthority('active');
    const recovered = await service.refreshGuild(guildId);
    expect(recovered.lastOperationId).toBe(original[4].operationId);
    expect(recovered.settings.autoReply.dice).toBe(false);
  });
  it('fences resource permission denial and rejects a substituted resolver identity', async () => {
    for (const scenario of ['resources', 'identity'] as const) {
      const { service, repo, session, setAuthority, denyResources } = await setupPendingAuthority();
      if (scenario === 'resources') denyResources();
      else setAuthority('spoof');
      const write = vi.spyOn(repo, 'compareAndSwap');
      write.mockClear();
      const recovered = await service.refreshGuild(guildId);
      expect(recovered.settings.autoReply.dice).toBe(true);
      expect(recovered.audit.at(-1)?.paths).toEqual([]);
      expect(write).toHaveBeenCalledTimes(1);
      expect(session.pending).toBe(false);
    }
  });
  it('refreshes a failed settings load automatically without opening a panel', async () => {
    const { service, repo } = await setup();
    repo.readsFail = true;
    await expect(service.refreshGuild(guildId)).rejects.toMatchObject({ code: 'unavailable' });
    expect(service.get(guildId)).toBeUndefined();
    repo.readsFail = false;
    expect((await service.refreshGuild(guildId)).revision).toBe(0);
    expect(service.get(guildId)).toBeDefined();
  });
  it('reconciles an uncertain write through background refresh without opening a panel', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    const write = vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async (...args) => {
      await MemoryRepo.prototype.compareAndSwap.apply(repo, args);
      repo.readsFail = true;
      return err(databaseError());
    });
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'pending' });
    expect(service.get(guildId)).toBeUndefined();
    repo.readsFail = false;
    expect((await service.refreshGuild(guildId)).revision).toBe(1);
    expect(service.get(guildId)?.settings.autoReply.dice).toBe(false);
    expect(session.pending).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('shares pending recovery across background refresh and concurrent panel access', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async () => {
      repo.readsFail = true;
      return err(databaseError());
    });
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'pending' });
    repo.readsFail = false;
    let entered: () => void = () => {};
    let release: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const delayed = new Promise<void>((resolve) => {
      release = resolve;
    });
    // spyOn returns the spy installed above; drop its first call.
    const write = vi.spyOn(repo, 'compareAndSwap').mockClear();
    write.mockImplementationOnce(async (...args) => {
      entered();
      await delayed;
      return MemoryRepo.prototype.compareAndSwap.apply(repo, args);
    });
    const refreshing = service.refreshGuild(guildId);
    await started;
    const panel = service.open(actor);
    const existing = service.getSession(session.id, actor);
    const anotherRefresh = service.refreshGuild(guildId);
    release();
    const [snapshot, opened, previous, again] = await Promise.all([
      refreshing,
      panel,
      existing,
      anotherRefresh,
    ]);
    expect(snapshot.revision).toBe(1);
    expect(again.revision).toBe(1);
    expect(opened.baseRevision).toBe(1);
    expect(previous.pending).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it('reissues the same operation when the original write can commit after an old readback', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    let original: Parameters<MemoryRepo['compareAndSwap']> | undefined;
    const write = vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async (...args) => {
      original = args;
      return err(databaseError());
    });
    const saved = await service.save(session.id, actor);
    expect(saved.revision).toBe(1);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0]?.[4].operationId).toBe(write.mock.calls[1]?.[4].operationId);
    expect((await MemoryRepo.prototype.compareAndSwap.apply(repo, original!)).ok).toBe(true);
    expect(repo.documents.get(`${botId}:${guildId}`)?.revision).toBe(1);
  });
  it('resets save locks after a thrown repository resolver and permits retry', async () => {
    const repo = new MemoryRepo();
    let calls = 0;
    const service = new GuildSettingsService({
      botId,
      capabilities: caps,
      repo: () => {
        calls++;
        if (calls === 4) throw new Error('Resolver offline');
        return repo;
      },
    });
    await service.initialize([guildId]);
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    await expect(service.save(session.id, actor)).rejects.toThrow('Resolver offline');
    expect(session.saving).toBe(false);
    expect(session.pending).toBe(false);
    expect((await service.save(session.id, actor)).revision).toBe(1);
  });
  it('locks a session while resources are validated and prevents concurrent mutations', async () => {
    const repo = new MemoryRepo();
    let release: () => void = () => {};
    let entered: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const validation = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = new GuildSettingsService({
      botId,
      capabilities: caps,
      repo: () => repo,
      validateResources: async () => {
        entered();
        await validation;
      },
    });
    await service.initialize([guildId]);
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    const saving = service.save(session.id, actor);
    await started;
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'pending' });
    await expect(service.stage(session.id, actor, session.draft)).rejects.toMatchObject({
      code: 'pending',
    });
    release();
    expect((await saving).revision).toBe(1);
  });
  it('clamps effective values after operator capability changes without blocking unrelated edits', async () => {
    const { repo, service } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.probability = 0.05;
    session.draft.socialPreview.maxUrlsPerMessage = 5;
    session.draft.features.social_preview.enabled = true;
    await service.save(session.id, actor);
    const reduced = {
      ...caps,
      features: { ...caps.features, social_preview: false },
      socialProviders: ['x'],
      maxPreviewUrls: 1,
      maxRandomProbability: 0.01,
      minCooldownSeconds: 10,
    };
    const restarted = new GuildSettingsService({
      botId,
      capabilities: reduced,
      repo: () => repo,
    });
    await restarted.initialize([guildId]);
    expect(restarted.get(guildId)?.settings.socialPreview.providers).toEqual(['x']);
    expect(restarted.get(guildId)?.settings.autoReply.probability).toBe(0.01);
    expect(restarted.get(guildId)?.settings.autoReply.cooldownSeconds).toBe(10);
    expect(restarted.get(guildId)?.settings.socialPreview.maxUrlsPerMessage).toBe(1);
    expect(restarted.isEnabled(guildId, 'social_preview')).toBe(false);
    const editing = await restarted.open(actor);
    expect(editing.draft.socialPreview.maxUrlsPerMessage).toBe(5);
    editing.draft.autoReply.dice = false;
    await restarted.save(editing.id, actor);
    expect(restarted.get(guildId)?.revision).toBe(2);
  });
  it('rejects unknown fields, invalid resource IDs, and capability escalation', async () => {
    const { service } = await setup();
    const session = await service.open(actor);
    const invalid = cloneSettings(session.draft);
    invalid.autoReply.probability = 0.8;
    await expect(service.stage(session.id, actor, invalid)).rejects.toMatchObject({
      code: 'invalid',
    });
    invalid.autoReply.probability = 0;
    invalid.features.auto_reply.channelIds = ['foreign'];
    await expect(service.stage(session.id, actor, invalid)).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(
      service.stage(session.id, actor, { ...session.draft, secret: true } as GuildSettings),
    ).rejects.toMatchObject({ code: 'invalid' });
  });
  it('inherits exclusions through ancestors and lets exclusions override allowlists', async () => {
    const { service } = await setup();
    const session = await service.open(actor);
    session.draft.features.auto_reply = {
      enabled: true,
      mode: 'allowlist',
      channelIds: [channelId],
      excludedChannelIds: [roleId],
    };
    await service.save(session.id, actor);
    expect(service.isEnabled(guildId, 'auto_reply', '400000000000000002', [channelId])).toBe(true);
    expect(service.isEnabled(guildId, 'auto_reply', channelId, [roleId])).toBe(false);
    expect(service.isEnabled(guildId, 'auto_reply')).toBe(false);
  });
  it('rejects component messages before the command response is bound', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    const reads = vi.spyOn(repo, 'find');
    await expect(
      service.getSession(session.id, { ...actor, messageId: channelId }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(() => service.beginModal(session.id, { ...actor, messageId: channelId })).toThrow();
    expect(reads).not.toHaveBeenCalled();
    await service.bindMessage(session.id, actor, channelId);
    await expect(
      service.getSession(session.id, { ...actor, messageId: channelId }),
    ).resolves.toMatchObject({ messageId: channelId });
  });
  it('begins a modal synchronously without database reads and checks fresh role authority', async () => {
    const { service, repo } = await setup();
    const manager = await service.open(actor);
    manager.draft.access = { mode: 'roles', roleIds: [roleId], categories: ['auto_reply'] };
    await service.save(manager.id, actor);
    const editor = { ...actor, manager: false, userId: '500000000000000002', roleIds: [roleId] };
    const session = await service.open(editor);
    await service.bindMessage(session.id, editor, channelId);
    const bound = { ...editor, messageId: channelId };
    const reads = vi.spyOn(repo, 'find');
    const modal = service.beginModal(session.id, bound);
    expect(modal.session.id).toBe(session.id);
    expect(modal.nonce).toBe(session.modalNonce);
    expect(reads).not.toHaveBeenCalled();
    expect(() => service.beginModal(session.id, { ...bound, userId: actor.userId })).toThrow();
    expect(() => service.beginModal(session.id, { ...bound, roleIds: [] })).toThrow();
    expect(reads).not.toHaveBeenCalled();
  });
  it('binds a modal nonce to its exact feature and rejects replay after context substitution', async () => {
    const { service } = await setup();
    const session = await service.open(actor);
    const { nonce } = service.beginModal(session.id, actor, 'scope_auto_reply');
    await expect(
      service.consumeModalNonce(session.id, actor, nonce, 'scope_moderation_vote'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(
      service.consumeModalNonce(session.id, actor, nonce, 'scope_auto_reply'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const entertainment = service.beginModal(session.id, actor, 'entertainment_gay');
    await expect(
      service.consumeModalNonce(session.id, actor, entertainment.nonce, 'entertainment_gay'),
    ).resolves.toMatchObject({ id: session.id });
    await expect(
      service.consumeModalNonce(session.id, actor, entertainment.nonce, 'entertainment_gay'),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
  it('binds one-use modal nonces to their owner and panel message', async () => {
    const { service } = await setup();
    const session = await service.open(actor);
    await service.bindMessage(session.id, actor, channelId);
    const bound = { ...actor, messageId: channelId };
    const nonce = await service.createModalNonce(session.id, bound);
    await expect(
      service.consumeModalNonce(session.id, { ...bound, userId: '500000000000000002' }, nonce),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await service.consumeModalNonce(session.id, bound, nonce);
    await expect(service.consumeModalNonce(session.id, bound, nonce)).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
  it('expires idle sessions, bounds capacity and invalidates guild drafts', async () => {
    let now = 0;
    const { service } = await setup(new MemoryRepo(), [guildId], () => now);
    const session = await service.open(actor);
    now = 600000;
    await expect(service.getSession(session.id, actor)).rejects.toMatchObject({ code: 'expired' });
    const sessions = new GuildSettingsSessions(() => 0, 1);
    sessions.open(actor, service.get(guildId)!);
    expect(() =>
      sessions.open({ ...actor, userId: '500000000000000002' }, service.get(guildId)!),
    ).toThrow();
    const active = await service.open(actor);
    service.forgetGuild(guildId);
    await expect(service.getSession(active.id, actor)).rejects.toMatchObject({ code: 'expired' });
  });
});

describe('earthquake settings policy', () => {
  const available: OperatorCapabilities = { ...caps, earthquake: { alerts: true, reports: true } };
  it('requires a destination, permits no role, and saves both switches independently', async () => {
    const { service } = await setup(new MemoryRepo(), [guildId], undefined, available);
    const session = await service.open(actor);
    const draft = cloneSettings(session.draft);
    draft.earthquake.alertsEnabled = true;
    await expect(service.stage(session.id, actor, draft)).rejects.toMatchObject({
      code: 'invalid',
    });
    draft.earthquake.channelId = channelId;
    await service.stage(session.id, actor, draft);
    await service.save(session.id, actor);
    expect(service.get(guildId)?.settings.earthquake).toEqual({
      alertsEnabled: true,
      reportsEnabled: false,
      channelId,
      roleId: null,
    });
  });
  it('rejects unavailable feeds and delegated edits to earthquake preferences', async () => {
    const { service } = await setup();
    const session = await service.open(actor);
    const draft = cloneSettings(session.draft);
    draft.earthquake = { alertsEnabled: true, reportsEnabled: false, channelId, roleId: null };
    await expect(service.stage(session.id, actor, draft)).rejects.toMatchObject({
      code: 'invalid',
    });
    const repo = new MemoryRepo();
    const settings = defaultGuildSettings(available);
    settings.access = { mode: 'everyone', roleIds: [], categories: ['auto_reply'] };
    await repo.seed({ botId, guildId, settings, revision: 0, audit: [], lastOperationId: 'seed' });
    const delegated = await setup(repo, [guildId], undefined, available);
    const editor = { ...actor, manager: false };
    const edit = await delegated.service.open(editor);
    const modified = cloneSettings(edit.draft);
    modified.earthquake.channelId = channelId;
    await expect(delegated.service.stage(edit.id, editor, modified)).rejects.toMatchObject({
      code: 'forbidden',
    });
  });
  it('clamps stored switches when upstream capabilities disappear without rewriting preferences', async () => {
    const repo = new MemoryRepo();
    const settings = defaultGuildSettings(available);
    settings.earthquake = { alertsEnabled: true, reportsEnabled: true, channelId, roleId };
    await repo.seed({ botId, guildId, settings, revision: 0, audit: [], lastOperationId: 'seed' });
    const { service } = await setup(repo);
    expect(service.get(guildId)?.settings.earthquake).toEqual({
      alertsEnabled: false,
      reportsEnabled: false,
      channelId,
      roleId,
    });
    expect(await repo.find(botId, guildId)).toMatchObject({
      ok: true,
      value: { settings: { earthquake: { alertsEnabled: true, reportsEnabled: true } } },
    });
  });
});

describe('immediate panel saves', () => {
  it('answers from memory without reading the database', async () => {
    const repo = new MemoryRepo();
    const { service } = await setup(repo);
    const reads = vi.spyOn(repo, 'find');
    expect(service.committed(guildId)?.revision).toBe(0);
    const session = service.openCached(actor);
    expect(service.peekSession(session.id, actor)).toBe(session);
    expect(() =>
      service.peekSession(session.id, { ...actor, userId: '500000000000000009' }),
    ).toThrow(expect.objectContaining({ code: 'forbidden' }));
    expect(() => service.openCached({ ...actor, guildId: otherGuild })).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
    expect(reads).not.toHaveBeenCalled();
  });
  it('refuses cached panels to members without access', async () => {
    const { service } = await setup();
    const member = { ...actor, userId: '500000000000000002', manager: false };
    expect(() => service.openCached(member)).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
  });
  it('extends a session on each use', async () => {
    let now = 0;
    const { service } = await setup(new MemoryRepo(), [guildId], () => now);
    const session = await service.open(actor);
    now = 500000;
    service.peekSession(session.id, actor);
    now = 900000;
    expect(service.peekSession(session.id, actor)).toBe(session);
  });
  it('saves one form, records the audit and reports the previous values', async () => {
    const repo = new MemoryRepo();
    const { service } = await setup(repo);
    const session = await service.open(actor);
    const committed = service.committed(guildId)!;
    const next = cloneSettings(committed.settings);
    next.moderationVote.threshold = 3;
    const change = await service.commitChange(session.id, actor, committed.settings, 0, next);
    expect(change.paths).toEqual(['moderationVote.threshold']);
    expect(change.before.moderationVote.threshold).toBe(5);
    expect(change.snapshot.revision).toBe(1);
    expect(change.snapshot.audit.at(-1)).toMatchObject({
      userId: actor.userId,
      paths: ['moderationVote.threshold'],
    });
  });
  it('returns without writing when nothing changed', async () => {
    const repo = new MemoryRepo();
    const { service } = await setup(repo);
    const session = await service.open(actor);
    const committed = service.committed(guildId)!;
    const write = vi.spyOn(repo, 'compareAndSwap');
    const change = await service.commitChange(
      session.id,
      actor,
      committed.settings,
      0,
      cloneSettings(committed.settings),
    );
    expect(change.paths).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });
  it('merges onto a newer revision unless the same fields changed', async () => {
    const { service } = await setup();
    const first = await service.open(actor);
    const second = await service.open({ ...actor, userId: '500000000000000002' });
    const base = cloneSettings(service.committed(guildId)!.settings);
    const one = cloneSettings(base);
    one.autoReply.dice = false;
    await service.commitChange(first.id, actor, base, 0, one);
    const other = { ...actor, userId: '500000000000000002' };
    const unrelated = cloneSettings(base);
    unrelated.moderationVote.threshold = 7;
    const merged = await service.commitChange(second.id, other, base, 0, unrelated);
    expect(merged.snapshot.settings.autoReply.dice).toBe(false);
    expect(merged.snapshot.settings.moderationVote.threshold).toBe(7);
    const clash = cloneSettings(base);
    clash.autoReply.dice = false;
    await expect(service.commitChange(second.id, other, base, 0, clash)).rejects.toMatchObject({
      code: 'conflict',
    });
  });
  it('keeps authority, validation and access-separation checks', async () => {
    const { service } = await setup();
    const manager = await service.open(actor);
    const base = cloneSettings(service.committed(guildId)!.settings);
    const access = cloneSettings(base);
    access.access = { mode: 'everyone', roleIds: [], categories: ['auto_reply'] };
    await service.commitChange(manager.id, actor, base, 0, access);
    const editor = { ...actor, userId: '500000000000000002', manager: false };
    const session = await service.open(editor);
    const current = cloneSettings(service.committed(guildId)!.settings);
    const forbidden = cloneSettings(current);
    forbidden.moderationVote.threshold = 9;
    await expect(
      service.commitChange(session.id, editor, current, 1, forbidden),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const invalid = cloneSettings(current);
    invalid.autoReply.probability = 0.9;
    await expect(
      service.commitChange(session.id, editor, current, 1, invalid),
    ).rejects.toMatchObject({
      code: 'invalid',
    });
    const incomplete = cloneSettings(current);
    incomplete.access = { mode: 'roles', roleIds: [], categories: [] };
    await expect(
      service.commitChange(manager.id, actor, current, 1, incomplete),
    ).rejects.toMatchObject({ code: 'invalid' });
  });
  it('refreshes the form base when a modal opens', async () => {
    const { service } = await setup();
    const session = await service.open(actor);
    const other = await service.open({ ...actor, userId: '500000000000000002' });
    const base = cloneSettings(service.committed(guildId)!.settings);
    const next = cloneSettings(base);
    next.autoReply.dice = false;
    await service.commitChange(other.id, { ...actor, userId: '500000000000000002' }, base, 0, next);
    service.beginModal(session.id, actor, 'auto_reply-behaviors');
    expect(session.baseRevision).toBe(1);
    expect(session.base.autoReply.dice).toBe(false);
  });
});

describe('GuildSettingsService guard paths', () => {
  it('shares one initialization between concurrent callers and waits for it', async () => {
    const repo = new MemoryRepo();
    const service = new GuildSettingsService({ botId, repo: () => repo, capabilities: caps });
    const first = service.initialize([guildId]);
    expect(service.initialize([otherGuild])).toBe(first);
    const ensured = service.ensureGuild(otherGuild);
    const refreshed = service.refreshGuild(guildId);
    await first;
    expect((await ensured).guildId).toBe(otherGuild);
    expect((await refreshed).guildId).toBe(guildId);
    expect(repo.documents.has(`${botId}:${otherGuild}`)).toBe(true);
  });

  it('refuses to refresh a guild before initialization', async () => {
    const repo = new MemoryRepo();
    const service = new GuildSettingsService({ botId, repo: () => repo, capabilities: caps });
    await expect(service.refreshGuild(guildId)).rejects.toMatchObject({
      code: 'unavailable',
      message: 'Settings are not initialized',
    });
    expect(repo.documents.size).toBe(0);
  });

  it('fails loading a guild whose defaults cannot be seeded', async () => {
    const repo = new MemoryRepo();
    vi.spyOn(repo, 'seed').mockResolvedValueOnce(err(databaseError()) as never);
    const service = new GuildSettingsService({ botId, repo: () => repo, capabilities: caps });
    await expect(service.initialize([guildId])).rejects.toMatchObject({ code: 'unavailable' });
    expect(service.get(guildId)).toBeUndefined();
    expect(service.committed(guildId)).toBeUndefined();
  });

  it('serves no committed snapshot while a write is unconfirmed', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async () => {
      repo.readsFail = true;
      return err(databaseError());
    });
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'pending' });
    expect(service.committed(guildId)).toBeUndefined();
    expect(service.get(guildId)).toBeUndefined();
    repo.readsFail = false;
    expect((await service.refreshGuild(guildId)).revision).toBe(1);
    expect(service.committed(guildId)?.revision).toBe(1);
  });

  it('rejects an actor of another bot on every entry point', async () => {
    const { service } = await setup();
    const foreign = { ...actor, botId: '100000000000000002' };
    await expect(service.open(foreign)).rejects.toMatchObject({ code: 'forbidden' });
    expect(() => service.openCached(foreign)).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
    expect(() => service.beginModal('any', foreign)).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
  });

  it('answers peeks from memory only while the guild is loaded and the actor keeps access', async () => {
    const { service, repo } = await setup();
    const manager = await service.open(actor);
    manager.draft.access = { mode: 'roles', roleIds: [roleId], categories: ['auto_reply'] };
    await service.save(manager.id, actor);
    const editor: GuildSettingsActor = {
      ...actor,
      userId: '500000000000000002',
      manager: false,
      roleIds: [roleId],
    };
    const session = await service.open(editor);
    expect(service.peekSession(session.id, editor)).toBe(session);
    expect(() => service.peekSession(session.id, { ...editor, roleIds: [] })).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
    repo.readsFail = true;
    await expect(service.refreshGuild(guildId)).rejects.toMatchObject({ code: 'unavailable' });
    expect(() => service.peekSession(session.id, editor)).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
    expect(() => service.beginModal(session.id, editor)).toThrow(
      expect.objectContaining({ code: 'unavailable' }),
    );
  });

  it('refuses a session that is mid-save before and after the guild reloads', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.saving = true;
    await expect(service.getSession(session.id, actor)).rejects.toMatchObject({
      code: 'pending',
    });
    session.saving = false;
    vi.spyOn(repo, 'find').mockImplementationOnce(async (...args) => {
      session.saving = true;
      return MemoryRepo.prototype.find.apply(repo, args);
    });
    await expect(service.getSession(session.id, actor)).rejects.toMatchObject({
      code: 'pending',
    });
  });

  it('allows a modal to open only on an idle session', async () => {
    const { service } = await setup();
    const session = await service.open(actor);
    session.saving = true;
    expect(() => service.beginModal(session.id, actor)).toThrow(
      expect.objectContaining({ code: 'pending' }),
    );
    session.saving = false;
    session.pending = true;
    expect(() => service.beginModal(session.id, actor)).toThrow(
      expect.objectContaining({ code: 'pending' }),
    );
    session.pending = false;
    const member = { ...actor, userId: '500000000000000009' };
    const other = await service.open(member);
    expect(() => service.beginModal(other.id, { ...member, manager: false })).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
  });

  it('binds a panel message once and refuses a different one', async () => {
    const { service } = await setup();
    const bound = { ...actor, messageId: '600000000000000001' };
    const session = service.openCached(bound);
    await service.bindMessage(session.id, bound, bound.messageId);
    await expect(
      service.bindMessage(session.id, bound, '600000000000000002'),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(session.messageId).toBe(bound.messageId);
    const unbound = service.openCached({ ...actor, userId: '500000000000000003' });
    await service.bindMessage(
      unbound.id,
      { ...actor, userId: '500000000000000003' },
      bound.messageId,
    );
    expect(unbound.messageId).toBe(bound.messageId);
  });

  it('returns the current snapshot without writing when a save changes nothing', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    const write = vi.spyOn(repo, 'compareAndSwap');
    const saved = await service.save(session.id, actor);
    expect(saved.revision).toBe(0);
    expect(saved).toBe(service.committed(guildId));
    expect(write).not.toHaveBeenCalled();
    expect(session.saving).toBe(false);
  });

  it('reports a conflict and unlocks the session when the write finds another revision', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    vi.spyOn(repo, 'compareAndSwap').mockResolvedValueOnce(ok(undefined));
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'conflict' });
    expect(session.pending).toBe(false);
    expect(session.saving).toBe(false);
    expect(session.operationId).toBeUndefined();
    expect((await service.save(session.id, actor)).revision).toBe(1);
  });

  it('retries the same operation after a thrown write and keeps the outcome', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    const write = vi.spyOn(repo, 'compareAndSwap').mockRejectedValueOnce(new Error('socket reset'));
    const saved = await service.save(session.id, actor);
    expect(saved.revision).toBe(1);
    expect(saved.settings.autoReply.dice).toBe(false);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0]?.[4].operationId).toBe(write.mock.calls[1]?.[4].operationId);
  });

  it('recovers another panel pending write before saving its own change', async () => {
    const { service, repo } = await setup();
    const first = await service.open(actor);
    const member = { ...actor, userId: '500000000000000002' };
    const second = await service.open(member);
    first.draft.autoReply.dice = false;
    vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async () => {
      repo.readsFail = true;
      return err(databaseError());
    });
    await expect(service.save(first.id, actor)).rejects.toMatchObject({ code: 'pending' });
    repo.readsFail = false;
    second.draft.autoReply.random = false;
    await expect(service.save(second.id, member)).rejects.toMatchObject({ code: 'conflict' });
    expect(service.committed(guildId)?.settings.autoReply.dice).toBe(false);
    expect(service.committed(guildId)?.settings.autoReply.random).toBe(true);
  });

  it('drops an unconfirmed write that another writer overtook and keeps their settings', async () => {
    const { service, repo } = await setup();
    const session = await service.open(actor);
    session.draft.autoReply.dice = false;
    vi.spyOn(repo, 'compareAndSwap').mockImplementationOnce(async () => {
      repo.readsFail = true;
      return err(databaseError());
    });
    await expect(service.save(session.id, actor)).rejects.toMatchObject({ code: 'pending' });
    repo.readsFail = false;
    const key = `${botId}:${guildId}`;
    const stored = repo.documents.get(key)!;
    const theirs = cloneSettings(stored.settings);
    theirs.autoReply.random = false;
    repo.documents.set(key, {
      ...stored,
      revision: 1,
      settings: theirs,
      lastOperationId: 'other-process',
    });
    const current = await service.refreshGuild(guildId);
    expect(current.revision).toBe(1);
    expect(current.settings.autoReply.random).toBe(false);
    expect(current.settings.autoReply.dice).toBe(true);
    expect(session.pending).toBe(false);
    expect(service.get(guildId)?.revision).toBe(1);
  });

  it('keeps the cancellation fence across recovery attempts that cannot confirm it', async () => {
    const { service, repo, session, setAuthority } = await setupPendingAuthority();
    setAuthority('revoked');
    const write = vi.spyOn(repo, 'compareAndSwap');
    write.mockClear();
    write.mockImplementationOnce(async () => {
      repo.readsFail = true;
      return err(databaseError());
    });
    await expect(service.refreshGuild(guildId)).rejects.toMatchObject({ code: 'pending' });
    const fence = session.cancellationOperationId;
    expect(fence).toBeDefined();
    repo.readsFail = false;
    const recovered = await service.refreshGuild(guildId);
    expect(recovered.lastOperationId).toBe(fence);
    expect(recovered.settings.autoReply.dice).toBe(true);
    expect(write.mock.calls.map((call) => call[4].operationId)).toEqual([fence, fence]);
    expect(session.pending).toBe(false);
  });

  it('keeps the effective rotation switch off when the deployment cannot rotate profiles', async () => {
    const repo = new MemoryRepo();
    const { service: seeding } = await setup(repo);
    const stored = seeding.committed(guildId)!;
    const settings = cloneSettings(stored.settings);
    settings.profileRotation.profiles = [
      { name: 'Spring Server', iconFile: `${'ab'.repeat(32)}.png` },
    ];
    settings.profileRotation.enabled = true;
    repo.documents.set(`${botId}:${guildId}`, { ...stored, revision: 1, settings });
    const without = await setup(repo, [guildId], undefined, { ...caps });
    expect(without.service.committed(guildId)?.settings.profileRotation.enabled).toBe(true);
    expect(without.service.get(guildId)?.settings.profileRotation.enabled).toBe(false);
    const withRotation = await setup(repo, [guildId], undefined, {
      ...caps,
      profileRotation: true,
    });
    expect(withRotation.service.get(guildId)?.settings.profileRotation.enabled).toBe(true);
  });
});
