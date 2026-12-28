import { setTimeout as sleep } from "node:timers/promises";

// Each entry is a wait before another attempt, so a file is tried at most three times.
const RETRY_DELAYS = [1_000, 4_000];

// Retries network errors, timeouts and temporary server errors. Other HTTP errors, such as 404,
// fail at once. Callers check the digest of the returned bytes, so a mismatch is never retried.
export async function download(url, { label, timeout, info = () => {}, delays = RETRY_DELAYS }) {
  for (let attempt = 0; ; attempt++) {
    let failure;
    let cause;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      await response.body?.cancel();
      failure = `HTTP ${response.status}`;
      if (response.status < 500 && ![408, 429].includes(response.status)) attempt = delays.length;
    } catch (error) {
      failure = error.cause?.code ?? error.message;
      cause = error;
    }
    if (attempt >= delays.length)
      throw new Error(`${label} download failed (${failure})`, { cause });
    info(`${label} download failed (${failure}); retrying in ${delays[attempt] / 1000}s`);
    await sleep(delays[attempt]);
  }
}
