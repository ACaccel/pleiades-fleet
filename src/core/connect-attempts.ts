/**
 * Process-wide bound on one outbound connection attempt.
 *
 * Node connects with happy eyeballs: it tries each resolved address in turn
 * and abandons an attempt that has not connected within 250 ms by default.
 * On a host without an IPv6 route that leaves IPv4 as the only working
 * address, so any server whose TCP handshake takes longer (a CDN node on
 * another continent, say) fails with `ETIMEDOUT` after a quarter of a second,
 * whatever deadline the request itself carries. Two seconds covers a
 * handshake that needs one retransmitted SYN; the request deadlines still
 * bound the total.
 */
import net from 'node:net';

export const CONNECT_ATTEMPT_TIMEOUT_MS = 2000;

/** Raise the per-address attempt timeout for every socket this process opens. */
export const applyConnectAttemptTimeout = (): void => {
  net.setDefaultAutoSelectFamilyAttemptTimeout(CONNECT_ATTEMPT_TIMEOUT_MS);
};
