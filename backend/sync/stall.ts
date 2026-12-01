// When a sync in flight is stuck rather than slow. Pure (tested).

/** a sync older than this is stuck, not slow (every request times out in
 *  30 s with a few retries): the next Sync starts over instead of joining it.
 *  Wall-clock, so a sync that was in flight while the Mac slept counts too. */
export const SYNC_STALL_MS = 10 * 60_000;

/** true when a new sync should abandon the one in flight: it stalled, or `restart` (back from sleep) */
export const shouldRestart = (startedAt: number, now: number, restart = false) => restart || now - startedAt >= SYNC_STALL_MS;
