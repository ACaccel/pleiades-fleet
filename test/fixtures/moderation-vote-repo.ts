/**
 * In-memory {@link ModerationVoteRepo} for handler, service and plugin
 * tests. It mirrors the Mongo repository's conditional state changes so
 * double-judgement guards can be exercised without a database.
 */
import { ok } from '../../src/core/result';
import type {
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
    this.votes.set(vote.id, { ...vote, messageId: null, status: 'open' });
    return ok(undefined);
  }

  public async bindMessage(botId: string, id: string, messageId: string) {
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

  public async beginJudging(botId: string, id: string) {
    const vote = this.votes.get(id);
    if (!vote || vote.botId !== botId || vote.status !== 'open') return ok(undefined);
    const judging: ModerationVote = { ...vote, status: 'judging' };
    this.votes.set(id, judging);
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
