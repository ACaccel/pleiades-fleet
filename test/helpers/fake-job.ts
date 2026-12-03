import { vi, type Mock } from 'vitest';
import type { Job } from 'node-schedule';

/**
 * A scheduled `Job` reduced to the one method the code under test calls,
 * with `cancel` kept as a spy. The single cast lives here so tests stay
 * free of it.
 */
export const buildFakeJob = (): Job & { readonly cancel: Mock } => {
  const job = { cancel: vi.fn() };
  return job as unknown as Job & { readonly cancel: Mock };
};
