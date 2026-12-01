/** Fullscreen triangle + shared helpers. */
export const FULLSCREEN = /* wgsl */ `
struct VsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs_full(@builtin(vertex_index) i: u32) -> VsOut {
  let p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VsOut;
  o.pos = vec4f(p[i], 0.0, 1.0);
  o.uv = vec2f(0.5 * p[i].x + 0.5, 0.5 - 0.5 * p[i].y);
  return o;
}
`;

/**
 * Film grain shared by Live (composite) and Studio (pack) - the same look on both paths (P2).
 * Two layers: fine 1 px grain + a coarser 2 px layer, which survives HEVC/AV1 encoding where
 * 1 px noise is flattened (Card 19: dark radial glows banded after encode). Shadows keep at least
 * 85 % of the amplitude, so dark gradients carry >= 1 8-bit level of noise and never show rings
 * (O5). Seeded by the frame number: deterministic (R19).
 */
export const GRAIN_WGSL = /* wgsl */ `
fn grainHash(p: vec2f) -> f32 {
  var q = fract(p * vec2f(443.897, 441.423));
  q += dot(q, q.yx + 19.19);
  return fract((q.x + q.y) * q.x);
}
fn filmGrain(px: vec2f, frame: f32, o: vec3f, amp: f32) -> vec3f {
  let seed = vec2f(frame * 17.0, frame * 29.0);
  let fine = grainHash(px + seed) - 0.5;
  let coarse = grainHash(floor(px * 0.5) + seed * 1.37 + vec2f(91.0, 7.0)) - 0.5;
  let w = max(0.85, 0.4 + 0.6 * dot(o, vec3f(0.3333)));
  return o + (0.65 * fine + 0.75 * coarse) * amp * w;
}
`;
