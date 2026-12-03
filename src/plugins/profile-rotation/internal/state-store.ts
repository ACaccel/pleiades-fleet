/**
 * The persisted rotation state of one bot in one server, beside the
 * server's uploaded profile images: `state.json` and, when the server had
 * an icon, `original-icon` with its bytes. The names are not stored image
 * names, so pruning unreferenced uploads never removes them. Files are
 * written whole (to a temporary name, then renamed) with `0600` modes.
 */
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../../../core/config/file-modes';
import type { GuildImageStore } from '../../../infra/guild-images/store';
import type { RotationState } from './schedule';

const STATE_FILE = 'state.json';
const ICON_FILE = 'original-icon';

const stateSchema = z
  .object({
    originalName: z.string().min(1).max(100),
    originalIcon: z.boolean(),
    nextAt: z.number().int().nonnegative(),
    lastProfile: z.string().nullable(),
    failures: z.number().int().nonnegative(),
  })
  .strict();

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

const writeWhole = async (file: string, data: string | Buffer): Promise<void> => {
  await mkdir(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE });
  const staging = `${file}.part`;
  await writeFile(staging, data, { mode: PRIVATE_FILE_MODE });
  await rename(staging, file);
};

export class RotationStateStore {
  public constructor(private readonly images: Pick<GuildImageStore, 'directory'>) {}

  private file(guildId: string, name: string): string {
    return path.join(this.images.directory('guild-profiles', guildId), name);
  }

  /**
   * The server's active rotation, or `undefined` when none is active.
   *
   * @throws {Error} when the state file exists but is unreadable or malformed,
   *   so an operator can repair it instead of the original being forgotten.
   */
  public async load(guildId: string): Promise<RotationState | undefined> {
    let text: string;
    try {
      text = await readFile(this.file(guildId, STATE_FILE), 'utf8');
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
    return stateSchema.parse(JSON.parse(text));
  }

  public async save(guildId: string, state: RotationState): Promise<void> {
    await writeWhole(this.file(guildId, STATE_FILE), JSON.stringify(state));
  }

  /** Keep the server's icon from before the rotation. */
  public async saveIcon(guildId: string, bytes: Buffer): Promise<void> {
    await writeWhole(this.file(guildId, ICON_FILE), bytes);
  }

  public async readIcon(guildId: string): Promise<Buffer> {
    return readFile(this.file(guildId, ICON_FILE));
  }

  /** Forget the rotation: its state, then the kept icon. */
  public async clear(guildId: string): Promise<void> {
    for (const name of [STATE_FILE, ICON_FILE])
      await unlink(this.file(guildId, name)).catch((error: unknown) => {
        if (!isMissing(error)) throw error;
      });
  }
}
