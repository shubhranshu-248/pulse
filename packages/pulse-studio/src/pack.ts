/**
 * CPU reference for the 10-bit frame layout. WebGPU `rgb10a2unorm` stores R in bits 0-9, G 10-19,
 * B 20-29, A 30-31 of a little-endian u32 - byte-identical to FFmpeg's `x2bgr10le`, so the read-back
 * goes to the encoder untouched (4 bytes/pixel, 33 MB per 4K frame).
 */
export function packRgb10(r: number, g: number, b: number): number {
  const q = (x: number) => Math.max(0, Math.min(1023, Math.round(x * 1023)));
  return (q(r) | (q(g) << 10) | (q(b) << 20) | (3 << 30)) >>> 0;
}

export function unpackRgb10(p: number): [number, number, number] {
  return [p & 1023, (p >>> 10) & 1023, (p >>> 20) & 1023];
}

/** The 10-bit value a pixel was dithered to, given a value in 0-1 and a threshold in [0, 1). */
export function dither10(x: number, threshold: number): number {
  return Math.max(0, Math.min(1023, Math.floor(x * 1023 + threshold)));
}

/** Rows of a read-back buffer are padded to 256 bytes (WebGPU copy rule); strip to tight rows. */
export function stripRowPadding(
  src: Uint8Array,
  width: number,
  height: number,
  bytesPerPixel = 4,
): Uint8Array {
  const tight = width * bytesPerPixel;
  const padded = Math.ceil(tight / 256) * 256;
  if (padded === tight) return src.subarray(0, tight * height);
  const out = new Uint8Array(tight * height);
  for (let y = 0; y < height; y++) out.set(src.subarray(y * padded, y * padded + tight), y * tight);
  return out;
}

/** ETA (s) from frames done, total and elapsed seconds. */
export function eta(done: number, total: number, elapsedSec: number): number {
  if (done <= 0) return Infinity;
  return (elapsedSec / done) * (total - done);
}
