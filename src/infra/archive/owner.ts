import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';

/**
 * What {@link archiveProcessExited} needs to know about this host. Injectable
 * so tests can describe a reboot or a reused process ID.
 */
export interface ProcessProbe {
  readonly hostname: string;
  /** This process's ID. */
  readonly pid: number;
  /** The kernel boot ID, or `undefined` where the host does not expose one. */
  readonly bootId: string | undefined;
  /** Start time of `pid` in clock ticks since boot, or `undefined` if unknown. */
  startTime(pid: number): string | undefined;
  /** `kill(pid, 0)`: true while the process exists, false once it is gone. */
  isAlive(pid: number): boolean | undefined;
}

const readTrimmed = (file: string): string | undefined => {
  try {
    const value = readFileSync(file, 'utf8').trim();
    return value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Field 22 of `/proc/<pid>/stat`. The command name (field 2) may contain spaces
 * and parentheses, so fields are counted from its closing parenthesis.
 */
const linuxStartTime = (pid: number): string | undefined => {
  const stat = readTrimmed(`/proc/${pid}/stat`);
  if (stat === undefined) return undefined;
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const start = fields[19];
  return start !== undefined && /^\d+$/.test(start) ? start : undefined;
};

/**
 * MongoDB limits an application name to 128 bytes; a bounded host part keeps
 * the whole ID well inside it.
 */
const HOST_PART_LENGTH = 40;

const liveProbe: ProcessProbe = {
  hostname: hostname().slice(0, HOST_PART_LENGTH),
  pid: process.pid,
  bootId: readTrimmed('/proc/sys/kernel/random/boot_id')?.replaceAll('-', ''),
  startTime: linuxStartTime,
  isAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ESRCH'
      ) {
        return false;
      }
      return undefined;
    }
  },
};

/** `-` stands for a part this host cannot report. */
const part = (value: string | undefined): string => value ?? '-';

/**
 * Identifies this process as the archive writer:
 * `<host>:<pid>:<boot id>:<start time>:<random>`. It is the owner lease's
 * `ownerId` and the MongoDB client's application name, so a later process can
 * look for both. The boot ID and start time tell a reused process ID apart from
 * the original writer.
 */
export const ARCHIVE_PROCESS_ID = [
  liveProbe.hostname,
  liveProbe.pid,
  part(liveProbe.bootId),
  part(liveProbe.startTime(liveProbe.pid)),
  randomBytes(8).toString('hex'),
].join(':');

/**
 * Whether `ownerId` (an {@link ARCHIVE_PROCESS_ID}) names a process on this
 * host that no longer exists.
 *
 * Exited: the ID names this process's PID (but is not this process), the host
 * has rebooted since (different boot ID), or the PID now belongs to a process
 * that started at another time. Otherwise the PID is signalled. Another host, a
 * malformed ID, a live process or one this process may not signal answer
 * `false`. IDs written before the boot ID was recorded (`<host>:<pid>:<uuid>`)
 * get only the PID checks.
 */
export const archiveProcessExited = (ownerId: string, probe: ProcessProbe = liveProbe): boolean => {
  if (ownerId === ARCHIVE_PROCESS_ID) return false;
  const parts = ownerId.split(':');
  if ((parts.length !== 3 && parts.length !== 5) || parts[0] !== probe.hostname) return false;
  if (!/^\d+$/.test(parts[1] ?? '')) return false;
  const pid = Number(parts[1]);
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  // Our own PID with another identity: the previous holder is gone.
  if (pid === probe.pid) return true;
  if (parts.length === 5) {
    const [, , bootId, startTime] = parts;
    if (bootId !== '-' && probe.bootId !== undefined && bootId !== probe.bootId) return true;
    const current = probe.startTime(pid);
    if (startTime !== '-' && current !== undefined && startTime !== current) return true;
  }
  return probe.isAlive(pid) === false;
};
