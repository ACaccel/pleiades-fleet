/**
 * `UserApiSettingRepo` — per-user AI provider configuration. Document
 * existence doubles as whitelist membership; the LLM-chat handler
 * checks `findByUserId` before any external API call.
 *
 * Update semantics are a partial `updateOne($set: patch)` — provider,
 * model, temperature, system_prompt, and web_search may each be
 * updated independently.
 */
import type { DatabaseError } from '../../core/errors/external-service-error';
import type { Result } from '../../core/result';
import type { GuildConnection } from '../connection';
import { dbResult } from '../error-translator';
import type { UserApiSettingDoc } from '../schemas/user-api-setting.schema';

/** Defaults applied when adding a new whitelist entry. */
export interface UserApiSettingDefaults {
  readonly provider: string;
  readonly model: string;
  readonly temperature: number;
  readonly system_prompt: string;
  readonly web_search: boolean;
}

/** Subset of fields permitted by the settings modal. */
export interface UserApiSettingPatch {
  readonly provider?: string;
  readonly model?: string;
  readonly temperature?: number;
  readonly system_prompt?: string;
  readonly web_search?: boolean;
}

export interface UserApiSettingRepo {
  /** Look up a user's settings; `ok(undefined)` when not whitelisted. */
  findByUserId(userId: string): Promise<Result<UserApiSettingDoc | undefined, DatabaseError>>;
  /** Every whitelist entry — used by ai_whitelist_list. */
  listAll(): Promise<Result<readonly UserApiSettingDoc[], DatabaseError>>;
  /** Create a whitelist entry with defaults. Caller must dedupe via findByUserId. */
  create(
    userId: string,
    defaults: UserApiSettingDefaults,
  ): Promise<Result<UserApiSettingDoc, DatabaseError>>;
  /** Apply a partial update; `ok(true)` when a document was matched. */
  update(userId: string, patch: UserApiSettingPatch): Promise<Result<boolean, DatabaseError>>;
  /** Remove a whitelist entry; `ok(true)` when a document was removed. */
  deleteByUserId(userId: string): Promise<Result<boolean, DatabaseError>>;
}

export class MongoUserApiSettingRepo implements UserApiSettingRepo {
  constructor(private readonly conn: GuildConnection) {}

  public async findByUserId(
    userId: string,
  ): Promise<Result<UserApiSettingDoc | undefined, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoUserApiSettingRepo.findByUserId',
        input: { userId },
      },
      async () => {
        const doc = await this.conn.models.UserApiSetting.findOne({ userId })
          .lean<UserApiSettingDoc>()
          .exec();
        return doc ?? undefined;
      },
    );
  }

  public async listAll(): Promise<Result<readonly UserApiSettingDoc[], DatabaseError>> {
    return dbResult('MongoUserApiSettingRepo.listAll', () =>
      this.conn.models.UserApiSetting.find({}).lean<UserApiSettingDoc[]>().exec(),
    );
  }

  public async create(
    userId: string,
    defaults: UserApiSettingDefaults,
  ): Promise<Result<UserApiSettingDoc, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoUserApiSettingRepo.create',
        input: { userId },
      },
      async () => {
        const created = await this.conn.models.UserApiSetting.create({ userId, ...defaults });
        return created.toObject<UserApiSettingDoc>();
      },
    );
  }

  public async update(
    userId: string,
    patch: UserApiSettingPatch,
  ): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoUserApiSettingRepo.update',
        input: { userId },
      },
      async () => {
        const res = await this.conn.models.UserApiSetting.updateOne(
          { userId },
          { $set: patch },
        ).exec();
        return res.matchedCount > 0;
      },
    );
  }

  public async deleteByUserId(userId: string): Promise<Result<boolean, DatabaseError>> {
    return dbResult(
      {
        operation: 'MongoUserApiSettingRepo.deleteByUserId',
        input: { userId },
      },
      async () => {
        const res = await this.conn.models.UserApiSetting.deleteOne({ userId }).exec();
        return res.deletedCount > 0;
      },
    );
  }
}
