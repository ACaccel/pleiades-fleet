/**
 * Images a server's managers upload through `/settings` (persona avatars,
 * rotation profile icons) and the server icon saved before a rotation,
 * stored under the data directory.
 *
 * Layout: `<data>/<kind>/<guildId>/<botId>/<sha256>.<ext>`. The bot level
 * keeps two bots in one server apart, because a deployment may share one
 * data directory and each bot prunes only the files its own settings no
 * longer reference. A name is the content hash and the type read from the
 * bytes, so a stored name can never leave its directory and saving the same
 * image twice keeps one file. Directories are `0700` and files `0600`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { readDataDirectory } from '../../core/config/paths';
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../../core/config/file-modes';
import { STORED_IMAGE_NAME } from '../../core/guild-settings';
import { HttpError, fetchBuffer } from '../http';

/** What the images are for; also the directory under the data root. */
export type GuildImageKind = 'personas' | 'guild-profiles';

/** Largest accepted image; Discord's own avatar and icon uploads stay well under it. */
export const GUILD_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/** Hosts that serve Discord attachments; uploads are fetched from nowhere else. */
const ATTACHMENT_HOSTS: ReadonlySet<string> = new Set([
  'cdn.discordapp.com',
  'media.discordapp.net',
]);

const DOWNLOAD_TIMEOUT_MS = 30_000;

/** Why an image was refused. */
export type GuildImageProblem = 'too_large' | 'unsupported' | 'unavailable';

export class GuildImageError extends Error {
  public override readonly name = 'GuildImageError';
  public constructor(
    public readonly problem: GuildImageProblem,
    options?: { readonly cause?: unknown },
  ) {
    super(`Guild image refused: ${problem}`, options);
  }
}

const startsWith = (bytes: Buffer, signature: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + signature.length &&
  signature.every((value, index) => bytes[offset + index] === value);

const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));

/**
 * The file extension for PNG, JPEG, GIF or WebP bytes, judged from the
 * content, never from a name or a declared type; `undefined` otherwise.
 */
export const imageExtension = (bytes: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | undefined => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpg';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'webp';
  return undefined;
};

const SNOWFLAKE = /^\d{17,20}$/;

const isMissing = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/**
 * The name `bytes` are stored under: their SHA-256 and image type.
 *
 * @throws {GuildImageError} when the bytes are too large or not a supported image.
 */
export const storedImageName = (bytes: Buffer): string => {
  if (bytes.length > GUILD_IMAGE_MAX_BYTES) throw new GuildImageError('too_large');
  const extension = imageExtension(bytes);
  if (extension === undefined) throw new GuildImageError('unsupported');
  return `${createHash('sha256').update(bytes).digest('hex')}.${extension}`;
};

export interface GuildImageStoreOptions {
  /** The data directory; `PLEIADES_DATA_DIR` or `./data` by default. */
  readonly root?: string;
  /** Fetches an upload; {@link downloadAttachment} by default. */
  readonly download?: (url: string) => Promise<Buffer>;
}

export class GuildImageStore {
  private readonly root: string;
  /** Fetch an uploaded attachment's bytes. */
  public readonly download: (url: string) => Promise<Buffer>;

  /** @param botId - The bot's client ID, which separates bots sharing a data directory. */
  public constructor(
    private readonly botId: string,
    options: GuildImageStoreOptions = {},
  ) {
    this.root = options.root ?? readDataDirectory();
    this.download = options.download ?? downloadAttachment;
  }

  /** This bot's directory for `kind` in `guildId`. */
  public directory(kind: GuildImageKind, guildId: string): string {
    if (!SNOWFLAKE.test(guildId) || !SNOWFLAKE.test(this.botId))
      throw new Error('Guild image directories need snowflake IDs');
    return path.join(this.root, kind, guildId, this.botId);
  }

  /**
   * Validate and store `bytes`, returning the stored name.
   *
   * @throws {GuildImageError} when the bytes are too large or not a supported image.
   */
  public async save(kind: GuildImageKind, guildId: string, bytes: Buffer): Promise<string> {
    const name = storedImageName(bytes);
    const directory = this.directory(kind, guildId);
    await mkdir(directory, { recursive: true, mode: PRIVATE_DIR_MODE });
    const target = path.join(directory, name);
    // Write beside the target and rename, so a reader never sees half a file.
    const staging = `${target}.${randomBytes(6).toString('hex')}.part`;
    await writeFile(staging, bytes, { mode: PRIVATE_FILE_MODE, flag: 'wx' });
    try {
      await rename(staging, target);
    } catch (error) {
      await unlink(staging).catch(() => undefined);
      throw error;
    }
    return name;
  }

  /** The stored image's bytes, or `null` when it is missing or the name is not a stored one. */
  public async read(kind: GuildImageKind, guildId: string, name: string): Promise<Buffer | null> {
    if (!STORED_IMAGE_NAME.test(name)) return null;
    try {
      return await readFile(path.join(this.directory(kind, guildId), name));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /**
   * Delete stored images not in `keep` that are older than `minimumAgeMs`.
   * The age spares a file a save just wrote, or one an undo may still restore.
   */
  public async prune(
    kind: GuildImageKind,
    guildId: string,
    keep: ReadonlySet<string>,
    minimumAgeMs: number,
    now: number = Date.now(),
  ): Promise<void> {
    const directory = this.directory(kind, guildId);
    let names: string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    for (const name of names) {
      if (!STORED_IMAGE_NAME.test(name) || keep.has(name)) continue;
      const file = path.join(directory, name);
      const { mtimeMs } = await stat(file);
      if (now - mtimeMs >= minimumAgeMs) await unlink(file).catch(() => undefined);
    }
  }
}

/**
 * Download a Discord attachment, refusing other hosts and anything over
 * {@link GUILD_IMAGE_MAX_BYTES}.
 *
 * @throws {GuildImageError} `too_large` over the limit, `unavailable` otherwise.
 */
export const downloadAttachment = async (url: string): Promise<Buffer> => {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch (cause) {
    throw new GuildImageError('unavailable', { cause });
  }
  if (!ATTACHMENT_HOSTS.has(host)) throw new GuildImageError('unavailable');
  try {
    const response = await fetchBuffer(url, {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      maxBytes: GUILD_IMAGE_MAX_BYTES,
      maxRedirects: 0,
    });
    return response.body;
  } catch (cause) {
    const tooLarge = cause instanceof HttpError && cause.code === 'ERR_BODY_TOO_LARGE';
    throw new GuildImageError(tooLarge ? 'too_large' : 'unavailable', { cause });
  }
};
