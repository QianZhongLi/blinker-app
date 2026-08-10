export class AuthKeyConflictNoticeGate {
  private readonly shownAt = new Map<string, number>();

  constructor(private readonly cooldownMs: number = 30_000) {}

  shouldPresent(deviceKey: string, now: number = Date.now()): boolean {
    const key = String(deviceKey || 'unknown');
    const previous = this.shownAt.get(key) || 0;
    if (now - previous < this.cooldownMs) return false;
    this.shownAt.set(key, now);
    return true;
  }

  clear(deviceKey?: string): void {
    if (deviceKey) this.shownAt.delete(deviceKey);
    else this.shownAt.clear();
  }
}
