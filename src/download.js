import { setTimeout as sleep } from "node:timers/promises";

// Each entry is a wait before another attempt, so a file is tried at most four times. Matrix jobs
// start together, so each wait varies by up to half either way to spread out their retries.
const RETRY_DELAYS = [2_000, 5_000, 15_000];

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
    const delay = Math.round(delays[attempt] * (0.5 + Math.random()));
    info(`${label} download failed (${failure}); retrying in ${(delay / 1000).toFixed(1)}s`);
    await sleep(delay);
  }
}
