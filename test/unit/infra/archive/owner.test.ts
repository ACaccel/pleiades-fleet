import { describe, expect, it, vi } from 'vitest';
import {
  ARCHIVE_PROCESS_ID,
  archiveProcessExited,
  type ProcessProbe,
} from '../../../../src/infra/archive/owner';

const probe = (overrides: Partial<ProcessProbe> = {}): ProcessProbe => ({
  hostname: 'host',
  pid: 100,
  bootId: 'boot1',
  startTime: () => '5000',
  isAlive: () => true,
  ...overrides,
});

describe('ARCHIVE_PROCESS_ID', () => {
  it('names host, pid, boot id, start time and a random part within MongoDB’s appName limit', () => {
    const parts = ARCHIVE_PROCESS_ID.split(':');
    expect(parts).toHaveLength(5);
    expect(parts[1]).toBe(String(process.pid));
    expect(parts[4]).toMatch(/^[0-9a-f]{16}$/);
    expect(Buffer.byteLength(ARCHIVE_PROCESS_ID)).toBeLessThan(128);
  });

  it('is never reported as exited for this process', () => {
    expect(archiveProcessExited(ARCHIVE_PROCESS_ID, probe({ isAlive: () => false }))).toBe(false);
  });
});

describe('archiveProcessExited', () => {
  it('treats an owner recorded before a reboot as exited, even when its pid is alive', () => {
    const isAlive = vi.fn(() => true);
    expect(archiveProcessExited('host:200:boot0:5000:aa', probe({ isAlive }))).toBe(true);
    expect(isAlive).not.toHaveBeenCalled();
  });

  it('treats a reused pid with another start time as exited', () => {
    expect(archiveProcessExited('host:200:boot1:4000:aa', probe())).toBe(true);
  });

  it('treats an owner carrying this process’s own pid as exited', () => {
    expect(archiveProcessExited('host:100:boot1:5000:aa', probe())).toBe(true);
    // Legacy IDs too: a new process reusing the old pid would otherwise wait forever.
    expect(archiveProcessExited('host:100:old', probe())).toBe(true);
  });

  it('keeps a live owner of the same boot and start time', () => {
    expect(archiveProcessExited('host:200:boot1:5000:aa', probe())).toBe(false);
  });

  it('falls back to signalling when the boot id or start time is unknown', () => {
    const gone = probe({ isAlive: () => false });
    expect(archiveProcessExited('host:200:-:-:aa', gone)).toBe(true);
    expect(archiveProcessExited('host:200:boot1:5000:aa', probe({ bootId: undefined }))).toBe(
      false,
    );
    expect(
      archiveProcessExited('host:200:boot1:5000:aa', probe({ startTime: () => undefined })),
    ).toBe(false);
    expect(
      archiveProcessExited(
        'host:200:boot1:5000:aa',
        probe({ startTime: () => undefined, isAlive: () => false }),
      ),
    ).toBe(true);
  });

  it('keeps an owner whose state cannot be determined', () => {
    expect(
      archiveProcessExited('host:200:boot1:5000:aa', probe({ isAlive: () => undefined })),
    ).toBe(false);
  });

  it.each([
    ['another host', 'other:200:boot1:5000:aa'],
    ['a malformed ID', 'host:200:boot1:aa'],
    ['a non-numeric pid', 'host:abc:boot1:5000:aa'],
    ['an unsafe pid', 'host:99999999999999999999:boot1:5000:aa'],
    ['a zero pid', 'host:0:boot1:5000:aa'],
  ])('keeps %s', (_case, ownerId) => {
    expect(archiveProcessExited(ownerId, probe({ isAlive: () => false }))).toBe(false);
  });

  it('reads this host through the live probe by default', () => {
    // pid 1 always exists and this process may not be able to signal it.
    const legacy = `${ARCHIVE_PROCESS_ID.split(':')[0]}:1:old`;
    expect(archiveProcessExited(legacy)).toBe(false);
  });
});
