/**
 * AudioWorklet capture (8.1): downmix whatever is connected to mono and write it, with the
 * AudioContext frame of each block, into the SharedArrayBuffer ring buffer the analysis worker
 * reads. Runs on the audio thread - no allocation per block.
 */
import { RingWriter, type RingBufferHandle } from '@pulse/engine/ring-buffer';

// AudioWorkletGlobalScope is not in lib.dom; declare the three globals this file uses.
declare const currentFrame: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

class CaptureProcessor extends AudioWorkletProcessor {
  private writer: RingWriter | null = null;
  private readonly mono = new Float32Array(128);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<{ type: 'ring'; ring: RingBufferHandle } | { type: 'stop' }>) => {
      this.writer = e.data.type === 'ring' ? new RingWriter(e.data.ring) : null;
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const first = input?.[0];
    if (!this.writer || !input || !first) return true;
    const n = first.length;
    const out = n === this.mono.length ? this.mono : new Float32Array(n);
    const g = 1 / input.length;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (const ch of input) s += ch[i] ?? 0;
      out[i] = s * g;
    }
    this.writer.write(out, currentFrame);
    return true;
  }
}

registerProcessor('pulse-capture', CaptureProcessor);
