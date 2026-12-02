import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Download `url` to `destination` (created exclusively) from one of `hosts`
 * over HTTPS, refusing redirects and anything larger than `maxBytes`. Callers
 * verify the content; `label` names the download in errors.
 */
export async function httpsDownload(url, destination, { hosts, maxBytes, label }) {
  if (url.protocol !== 'https:' || !hosts.includes(url.hostname)) {
    throw new Error(`${label} downloads must use the official HTTPS host.`);
  }
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`${label} download failed (${response.status}): ${url.pathname}`);
  }
  let received = 0;
  const limit = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      callback(
        received > maxBytes ? new Error(`${label} download exceeds the size limit.`) : null,
        chunk,
      );
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    limit,
    createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
  );
}
