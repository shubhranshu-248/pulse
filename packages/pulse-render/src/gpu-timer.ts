/// <reference types="@webgpu/types" />

/**
 * GPU time per frame from timestamp queries (Card 16: the onSubmittedWorkDone round trip measured
 * queue latency, ~20 ms on the Intel GPU while frames arrived every 4 ms). `begin` marks the start,
 * `end` the end, both as empty compute passes, so any scene can be timed without touching its passes.
 * Results arrive a few frames later through `onResult`. Without the 'timestamp-query' feature every
 * call is a no-op and `supported` is false.
 */
export class GpuTimer {
  readonly supported: boolean;
  private readonly query: GPUQuerySet | null;
  private readonly resolve: GPUBuffer | null;
  private readonly pool: { buf: GPUBuffer; busy: boolean }[] = [];
  private open = false;

  constructor(
    device: GPUDevice,
    private readonly onResult: (gpuMs: number) => void,
  ) {
    this.supported = device.features.has('timestamp-query');
    this.query = null;
    this.resolve = null;
    if (!this.supported) return;
    this.query = device.createQuerySet({ type: 'timestamp', count: 2 });
    this.resolve = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    for (let i = 0; i < 4; i++)
      this.pool.push({
        buf: device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
        busy: false,
      });
  }

  private mark(enc: GPUCommandEncoder, index: 0 | 1): void {
    if (!this.query) return;
    const p = enc.beginComputePass({
      timestampWrites:
        index === 0
          ? { querySet: this.query, beginningOfPassWriteIndex: 0 }
          : { querySet: this.query, endOfPassWriteIndex: 1 },
    });
    p.end();
  }

  begin(enc: GPUCommandEncoder): void {
    this.mark(enc, 0);
    this.open = true;
  }

  /** Mark the end and copy the result out (call before finishing the encoder). */
  end(enc: GPUCommandEncoder): (() => void) | null {
    if (!this.query || !this.resolve || !this.open) return null;
    this.open = false;
    this.mark(enc, 1);
    const slot = this.pool.find((s) => !s.busy);
    if (!slot) return null; // read-backs still pending: skip this frame's measurement
    enc.resolveQuerySet(this.query, 0, 2, this.resolve, 0);
    enc.copyBufferToBuffer(this.resolve, 0, slot.buf, 0, 16);
    slot.busy = true;
    // After submit: map and report.
    return () => {
      void slot.buf.mapAsync(GPUMapMode.READ).then(
        () => {
          const t = new BigUint64Array(slot.buf.getMappedRange());
          const ns = t[1]! > t[0]! ? Number(t[1]! - t[0]!) : 0;
          slot.buf.unmap();
          slot.busy = false;
          if (ns > 0) this.onResult(ns / 1e6);
        },
        () => {
          slot.busy = false;
        },
      );
    };
  }

  destroy(): void {
    this.query?.destroy();
    this.resolve?.destroy();
    for (const s of this.pool) s.buf.destroy();
  }
}
