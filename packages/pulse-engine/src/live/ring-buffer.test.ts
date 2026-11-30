import { describe, expect, it } from 'vitest';
import { RingReader, RingWriter, createRingBuffer } from './ring-buffer';

describe('SharedArrayBuffer ring buffer', () => {
  it('passes samples through, across the wrap-around, with audio-clock times', () => {
    const h = createRingBuffer(4096, 48000);
    const w = new RingWriter(h);
    const r = new RingReader(h);
    let frame = 48000 * 3; // the context had been running for 3 s
    let value = 0;
    const seen: number[] = [];
    for (let block = 0; block < 100; block++) {
      const b = new Float32Array(128).map(() => value++);
      w.write(b, frame);
      frame += 128;
      const out = new Float32Array(r.available());
      expect(r.copy(r.position, out)).toBe(true);
      expect(r.timeOf(r.position)).toBeCloseTo(3 + (block * 128) / 48000, 9);
      r.position += out.length;
      seen.push(...out);
    }
    expect(seen).toEqual(Array.from({ length: 12800 }, (_, i) => i));
    expect(r.written).toBe(12800);
  });
  it('detects an overrun and can catch up', () => {
    const h = createRingBuffer(4096, 44100);
    const w = new RingWriter(h);
    const r = new RingReader(h);
    for (let i = 0; i < 40; i++) w.write(new Float32Array(128), i * 128);
    expect(r.copy(0, new Float32Array(128))).toBe(false);
    expect(r.catchUp(1024)).toBe(5120 - 1024);
    expect(r.copy(r.position, new Float32Array(1024))).toBe(true);
  });
  it('requires a power-of-two capacity', () => {
    expect(() => createRingBuffer(5000, 44100)).toThrow(RangeError);
  });
});
