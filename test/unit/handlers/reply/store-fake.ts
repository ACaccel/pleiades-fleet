/**
 * An in-memory `ReplyRepo` with the Mongo repository's semantics: keyword
 * entries include rows without a type, listings are newest first, and a
 * malformed id finds nothing. `fail` makes every read or write fail.
 */
import { Types } from 'mongoose';

import { err, ok } from '../../../../src/core/result';
import { databaseErrorFrom } from '../../../../src/persistence/error-translator';
import type {
  NewReply,
  ReplyFilter,
  ReplyRepo,
} from '../../../../src/persistence/repositories/reply.repo';
import type { ReplyDoc } from '../../../../src/persistence/schemas/reply.schema';

export type Failure = 'find' | 'create' | 'count' | 'delete';

export interface StoredReply {
  readonly _id: Types.ObjectId;
  readonly type?: 'keyword' | 'random';
  readonly input?: string;
  readonly reply: string;
  readonly created_by?: string;
}

/** A keyword entry; `at` orders entries by creation, later is newer. */
export const keywordEntry = (input: string, reply: string, createdBy = 'author', at = 0) => ({
  _id: Types.ObjectId.createFromTime(1_700_000_000 + at),
  type: 'keyword' as const,
  input,
  reply,
  created_by: createdBy,
});

export const randomEntry = (reply: string, createdBy = 'author', at = 0) => ({
  _id: Types.ObjectId.createFromTime(1_700_000_000 + at),
  type: 'random' as const,
  reply,
  created_by: createdBy,
});

const isRandom = (row: StoredReply): boolean => row.type === 'random';

const matches = (row: StoredReply, filter: ReplyFilter): boolean => {
  if (filter.type === undefined) return true;
  if (filter.type === 'random') return isRandom(row);
  return !isRandom(row) && (filter.input === undefined || row.input === filter.input);
};

export const buildReplyStore = (
  rows: readonly StoredReply[],
  fail?: Failure,
): { readonly store: StoredReply[]; readonly reply: ReplyRepo } => {
  const store = [...rows];
  const failure = () => err(databaseErrorFrom(new Error('boom'), { operation: 'test' }));
  const docs = (list: readonly StoredReply[]) => list as unknown as ReplyDoc[];
  const reply: ReplyRepo = {
    findExact: async (entry: NewReply) =>
      fail === 'find'
        ? failure()
        : ok(
            docs(
              store.filter((row) =>
                entry.type === 'random'
                  ? isRandom(row) && row.reply === entry.reply
                  : !isRandom(row) && row.input === entry.input && row.reply === entry.reply,
              ),
            ),
          ),
    findByInput: async (input) =>
      fail === 'find'
        ? failure()
        : ok(docs(store.filter((row) => !isRandom(row) && row.input === input))),
    sampleRandom: async () => (fail === 'find' ? failure() : ok(docs(store.filter(isRandom))[0])),
    countAll: async () => (fail === 'count' ? failure() : ok(store.length)),
    countByCreator: async (createdBy) =>
      fail === 'count' ? failure() : ok(store.filter((row) => row.created_by === createdBy).length),
    listKeywords: async () =>
      fail === 'find'
        ? failure()
        : ok(
            [
              ...new Set(
                store.flatMap((row) =>
                  isRandom(row) || row.input === undefined ? [] : [row.input],
                ),
              ),
            ].sort(),
          ),
    listPage: async (filter, skip, limit) => {
      if (fail === 'find') return failure();
      const matching = store
        .filter((row) => matches(row, filter))
        .sort((a, b) => b._id.toString().localeCompare(a._id.toString()));
      return ok({ total: matching.length, items: docs(matching.slice(skip, skip + limit)) });
    },
    findById: async (id) =>
      fail === 'find' ? failure() : ok(docs(store.filter((row) => row._id.toString() === id))[0]),
    create: async (entry, createdBy) => {
      if (fail === 'create') return failure();
      const row = { _id: new Types.ObjectId(), ...entry, created_by: createdBy };
      store.push(row);
      return ok(row as unknown as ReplyDoc);
    },
    deleteById: async (id) => {
      if (fail === 'delete') return failure();
      const index = store.findIndex((row) => row._id.toString() === id);
      if (index === -1) return ok(false);
      store.splice(index, 1);
      return ok(true);
    },
  };
  return { store, reply };
};
