/**
 * In-memory {@link ModerationVoteRepo} for handler, service and plugin
 * tests. It mirrors the Mongo repository's conditional state changes so
 * double-judgement guards can be exercised without a database.
 */
import type { DatabaseError } from '../../src/core/errors';
import { ok, type Result } from '../../src/core/result';
import type {
  BallotChoice,
  BallotOutcome,
  CreateModerationVoteOutcome,
  ModerationVote,
  ModerationVoteRepo,
  NewModerationVote,
} from '../../src/persistence/repositories/moderation-vote.repo';

export class FakeModerationVoteRepo implements ModerationVoteRepo {
  public readonly votes = new Map<string, ModerationVote>();

  public seed(vote: ModerationVote): void {
    this.votes.set(vote.id, vote);
  }

  public async create(vote: NewModerationVote) {
    if (vote.kind === 'thread_ban') {
      const open = [...this.votes.values()].filter(
        (entry) =>
          entry.kind === 'thread_ban' &&
          entry.botId === vote.botId &&
          entry.channelId === vote.channelId &&
          (entry.status === 'open' || entry.status === 'judging'),
      );
      if (open.some((entry) => entry.targetId === vote.targetId))
        return ok<CreateModerationVoteOutcome>('target_busy');
      if (open.some((entry) => entry.initiatorId === vote.initiatorId))
        return ok<CreateModerationVoteOutcome>('initiator_busy');
    }
    this.votes.set(vote.id, {
      ...vote,
      messageId: null,
      status: 'open',
      ...(vote.ballotMode === 'button' ? { ballots: {} } : {}),
    });
    return ok<CreateModerationVoteOutcome>('created');
  }

  public async find(botId: string, id: string) {
    const vote = this.votes.get(id);
    return ok(vote?.botId === botId ? vote : undefined);
  }

  public async castBallot(
    botId: string,
    id: string,
    userId: string,
    choice: BallotChoice,
    now: number,
  ) {
    const vote = this.votes.get(id);
    if (
      !vote ||
      vote.botId !== botId ||
      vote.ballotMode !== 'button' ||
      vote.status !== 'open' ||
      vote.endsAt <= now
    )
      return ok<BallotOutcome>({ status: 'closed' });
    const ballots = { ...(vote.ballots ?? {}) };
    const retracted = ballots[userId] === choice;
    if (retracted) delete ballots[userId];
    else ballots[userId] = choice;
    const updated: ModerationVote = { ...vote, ballots };
    this.votes.set(id, updated);
    return ok<BallotOutcome>({ status: retracted ? 'retracted' : 'cast', vote: updated });
  }

  public async recordPunishment(
    botId: string,
    id: string,
    mode: 'timeout' | 'message_ban',
    until: number,
  ) {
    const vote = this.votes.get(id);
    if (!vote || vote.botId !== botId) return ok(false);
    this.votes.set(id, { ...vote, punishment: { mode, until } });
    return ok(true);
  }

  public async listPunishing(botId: string, now: number) {
    return ok(
      [...this.votes.values()].filter(
        (vote) => vote.botId === botId && (vote.punishment?.until ?? 0) > now,
      ),
    );
  }

  public async hasRecentFailure(botId: string, channelId: string, targetId: string, since: number) {
    return ok(
      [...this.votes.values()].some(
        (vote) =>
          vote.botId === botId &&
          vote.kind === 'thread_ban' &&
          vote.channelId === channelId &&
          vote.targetId === targetId &&
          vote.status === 'failed' &&
          (vote.closedAt ?? 0) >= since,
      ),
    );
  }

  public async bindMessage(
    botId: string,
    id: string,
    messageId: string,
  ): Promise<Result<boolean, DatabaseError>> {
    const vote = this.votes.get(id);
    if (!vote || vote.botId !== botId || vote.messageId !== null) return ok(false);
    this.votes.set(id, { ...vote, messageId });
    return ok(true);
  }

  public async listOpen(botId: string) {
    return ok(
      [...this.votes.values()].filter((vote) => vote.botId === botId && vote.status === 'open'),
    );
  }

  /** Which process holds each `judging` vote; mirrors the stored `judged_by`. */
  public readonly judgedBy = new Map<string, string>();

  public async reopenInterrupted(botId: string, processId: string) {
    let reopened = 0;
    for (const [id, vote] of this.votes) {
      if (vote.botId !== botId || vote.status !== 'judging') continue;
      if (this.judgedBy.get(id) === processId) continue;
      this.votes.set(id, { ...vote, status: 'open' });
      this.judgedBy.delete(id);
      reopened += 1;
    }
    return ok(reopened);
  }

  public async beginJudging(botId: string, id: string, processId: string) {
    const vote = this.votes.get(id);
    if (!vote || vote.botId !== botId || vote.status !== 'open') return ok(undefined);
    const judging: ModerationVote = { ...vote, status: 'judging' };
    this.votes.set(id, judging);
    this.judgedBy.set(id, processId);
    return ok(judging);
  }

  public async close(
    botId: string,
    id: string,
    from: 'open' | 'judging',
    status: 'passed' | 'failed' | 'cancelled',
    now: number,
  ) {
    const vote = this.votes.get(id);
    if (!vote || vote.botId !== botId || vote.status !== from) return ok(false);
    this.votes.set(id, { ...vote, status, closedAt: now });
    return ok(true);
  }
}
