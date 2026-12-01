/** Rolling frame-time statistics (O4: p99 <= 16.7 ms). */
export class FrameStats {
  private readonly times: number[] = [];
  constructor(private readonly capacity = 600) {}

  push(ms: number): void {
    this.times.push(ms);
    if (this.times.length > this.capacity) this.times.shift();
  }

  get count(): number {
    return this.times.length;
  }

  percentile(p: number): number {
    if (this.times.length === 0) return 0;
    const s = [...this.times].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
  }

  get fps(): number {
    if (this.times.length === 0) return 0;
    return 1000 / (this.times.reduce((a, b) => a + b, 0) / this.times.length);
  }

  summary(): { n: number; p50: number; p95: number; p99: number; max: number; fps: number } {
    return {
      n: this.times.length,
      p50: this.percentile(50),
      p95: this.percentile(95),
      p99: this.percentile(99),
      max: this.percentile(100), // no Math.max(...spread): overflows past ~120k samples (Card 16)
      fps: this.fps,
    };
  }

  /** How many samples exceed `ms` (e.g. frames that missed a refresh). */
  countAbove(ms: number): number {
    return this.times.filter((t) => t > ms).length;
  }

  reset(): void {
    this.times.length = 0;
  }
}
