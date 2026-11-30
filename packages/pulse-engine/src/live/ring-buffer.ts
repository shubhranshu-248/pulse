/**
 * Single-producer / single-consumer audio ring buffer on a SharedArrayBuffer (8.1, Section 5).
 * The AudioWorklet writes mono samples plus the AudioContext frame of each block; the analysis
 * worker reads them without locks. The write index only grows (Atomics, release/acquire), so
 * the reader can tell how far behind it is and whether it was overrun.
 *
 * Layout: Int32 header [writeIndexLo, writeIndexHi, overruns, _] + Float64 [blockFrame, blockIndex]
 * + Float32 data[capacity].
 */
const HEADER_I32 = 4;
const HEADER_F64 = 2;
const HEADER_BYTES = HEADER_I32 * 4 + HEADER_F64 * 8;

export interface RingBufferHandle {
  sab: SharedArrayBuffer;
  capacity: number;
  sampleRate: number;
}

export function createRingBuffer(capacity: number, sampleRate: number): RingBufferHandle {
  if (capacity < 4096 || (capacity & (capacity - 1)) !== 0)
    throw new RangeError('capacity must be a power of two >= 4096');
  return { sab: new SharedArrayBuffer(HEADER_BYTES + capacity * 4), capacity, sampleRate };
}

class RingView {
  protected readonly head: Int32Array;
  protected readonly clock: Float64Array;
  protected readonly data: Float32Array;
  protected readonly mask: number;
  readonly capacity: number;
  readonly sampleRate: number;
  constructor(h: RingBufferHandle) {
    this.head = new Int32Array(h.sab, 0, HEADER_I32);
    this.clock = new Float64Array(h.sab, HEADER_I32 * 4, HEADER_F64);
    this.data = new Float32Array(h.sab, HEADER_BYTES, h.capacity);
    this.capacity = h.capacity;
    this.mask = h.capacity - 1;
    this.sampleRate = h.sampleRate;
  }
  /** Total samples ever written (53-bit safe: lo/hi int32 pair). */
  get written(): number {
    const hi = Atomics.load(this.head, 1);
    const lo = Atomics.load(this.head, 0) >>> 0;
    return hi * 4294967296 + lo;
  }
}

/** Producer side (AudioWorklet). */
export class RingWriter extends RingView {
  /**
   * Append one block. `contextFrame` is the AudioContext sample frame of the block's first sample
   * (AudioWorkletGlobalScope.currentFrame).
   */
  write(samples: Float32Array, contextFrame: number): void {
    const w = this.written;
    for (let i = 0; i < samples.length; i++) this.data[(w + i) & this.mask] = samples[i]!;
    // Clock first, then publish the index (the reader loads the index first).
    this.clock[0] = contextFrame;
    this.clock[1] = w;
    const next = w + samples.length;
    Atomics.store(this.head, 1, Math.floor(next / 4294967296));
    Atomics.store(this.head, 0, (next % 4294967296) | 0);
  }
}

/** Consumer side (analysis worker). */
export class RingReader extends RingView {
  /** Index of the next sample this reader will return. */
  position = 0;

  /** Samples available to read now. */
  available(): number {
    return this.written - this.position;
  }

  /**
   * Copy samples [from, from + dest.length) into dest. Returns false if they are no longer in the
   * buffer (overrun) or not written yet.
   */
  copy(from: number, dest: Float32Array): boolean {
    const w = this.written;
    if (from < 0 || from + dest.length > w || w - from > this.capacity) return false;
    for (let i = 0; i < dest.length; i++) dest[i] = this.data[(from + i) & this.mask]!;
    return this.written - from <= this.capacity; // re-check: not overwritten while copying
  }

  /** AudioContext time (seconds) of sample index `i`. */
  timeOf(i: number): number {
    const frame = this.clock[0]!;
    const index = this.clock[1]!;
    return (frame + (i - index)) / this.sampleRate;
  }

  /** Jump to the newest data if the reader fell more than `maxLagSamples` behind. Returns skipped. */
  catchUp(maxLagSamples: number): number {
    const lag = this.available();
    if (lag <= maxLagSamples) return 0;
    const skip = lag - maxLagSamples;
    this.position += skip;
    return skip;
  }
}
