export class ManualChangeTracker {
  private activeCommands = 0;
  private suppressUntil = 0;
  private readonly now: () => number;
  private readonly suppressionMs: number;

  constructor(now: () => number = Date.now, suppressionMs = 1500) {
    this.now = now;
    this.suppressionMs = suppressionMs;
  }

  begin(): void {
    this.activeCommands++;
  }

  end(): void {
    if (this.activeCommands === 0) return;
    this.activeCommands--;
    if (this.activeCommands === 0) {
      this.suppressUntil = this.now() + this.suppressionMs;
    }
  }

  shouldRecord(): boolean {
    return this.activeCommands === 0 && this.now() >= this.suppressUntil;
  }
}
