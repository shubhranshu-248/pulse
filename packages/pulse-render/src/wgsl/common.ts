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
 *
 * Integer PCG hash on whole pixel coordinates + the frame number (Card 19): the old float hash
 * fed values ~1e7 into f32 and stopped varying along y after a few hundred frames, turning the
 * grain into vertical stripes that read as banding. Integer maths is also bit-exact on every GPU
 * (O6, R19).
 *
 * Two layers: a fine 1 px layer that changes every frame (the film feel) and a coarser 2 px layer
 * that stays put, so where the encoder copies a dark block from the previous frame the copy is
 * still correct and no flat patch appears; it is stronger in the near-black glow falloff. Shadows keep at least 85 % of the amplitude, so dark
 * gradients always carry >= 1 8-bit level of noise (O5).
 */
export const GRAIN_WGSL = /* wgsl */ `
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn grainHash(p: vec2u, seed: u32) -> f32 {
  return f32(pcg(p.x ^ pcg(p.y ^ pcg(seed)))) * (1.0 / 4294967296.0);
}
fn filmGrain(px: vec2f, frame: f32, o: vec3f, amp: f32) -> vec3f {
  let ip = vec2u(max(px, vec2f(0.0)));
  let fine = grainHash(ip, u32(max(frame, 0.0)) * 2u + 1u) - 0.5;
  let coarse = grainHash(ip / 2u, 0u) - 0.5;
  let luma = dot(o, vec3f(0.3333));
  let w = max(0.85, 0.4 + 0.6 * luma);
  // The static coarse layer is stronger in the near-black glow falloff (display ~0.04-0.10), where
  // the encoder copies flat blocks: a stronger static pattern keeps those copies from going flat
  // (Card 19 round 4: drop 192/MP, outro 258/MP, all on the glow edge at grey 14-16).
  let coarseW = mix(1.15, 0.75, smoothstep(0.06, 0.14, luma));
  return o + (0.65 * fine + coarseW * coarse) * amp * w;
}
`;
