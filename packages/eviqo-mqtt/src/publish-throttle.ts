/**
 * Publish throttle for sensor state topics
 *
 * A charging charger streams live updates for every widget several times a
 * second. Publishing every one of them to MQTT (retained) makes Home
 * Assistant record a state change for each tiny wobble (11.44 -> 11.45 kW),
 * which is a lot of pointless database writes. This drops:
 *
 * - repeats of the value already published (refreshed every `refreshMs` so a
 *   retained value never goes stale on the broker), and
 * - changed values that arrive sooner than `minIntervalMs` after the last
 *   publish to the same topic. The newest dropped value is remembered and
 *   handed out by `drainPending()` once its interval has elapsed, so the final
 *   value of a burst is never lost.
 */
export class PublishThrottle {
  private last = new Map<string, { value: string; at: number }>();
  private pending = new Map<string, string>();

  constructor(
    private readonly minIntervalMs: number,
    private readonly refreshMs = 5 * 60 * 1000
  ) {}

  /** True when a value should be published to this topic now. */
  shouldPublish(topic: string, value: string, now = Date.now()): boolean {
    if (this.minIntervalMs <= 0) return true;

    const prev = this.last.get(topic);
    if (!prev) {
      this.record(topic, value, now);
      return true;
    }

    if (value === prev.value) {
      this.pending.delete(topic);
      if (now - prev.at >= this.refreshMs) {
        this.record(topic, value, now);
        return true;
      }
      return false;
    }

    if (now - prev.at < this.minIntervalMs) {
      this.pending.set(topic, value); // keep only the newest
      return false;
    }

    this.record(topic, value, now);
    return true;
  }

  /**
   * Values that were held back and are now old enough to publish. Call this
   * periodically (the gateway does it on every rotation tick).
   */
  drainPending(now = Date.now()): Array<{ topic: string; value: string }> {
    const out: Array<{ topic: string; value: string }> = [];
    for (const [topic, value] of this.pending) {
      const prev = this.last.get(topic);
      if (!prev || now - prev.at >= this.minIntervalMs) {
        this.pending.delete(topic);
        if (!prev || prev.value !== value) {
          this.record(topic, value, now);
          out.push({ topic, value });
        }
      }
    }
    return out;
  }

  /** Forget everything (e.g. after the MQTT connection was re-established). */
  reset(): void {
    this.last.clear();
    this.pending.clear();
  }

  private record(topic: string, value: string, now: number): void {
    this.last.set(topic, { value, at: now });
    this.pending.delete(topic);
  }
}
