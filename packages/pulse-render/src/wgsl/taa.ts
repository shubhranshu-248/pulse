import { FULLSCREEN } from './common';

/**
 * TAA resolve without motion vectors (P3 scenes move slowly): current jittered frame blended into
 * history, history clamped to the current 3x3 neighbourhood in YCoCg to stop ghosting.
 */
export const TAA_WGSL = /* wgsl */ `
${FULLSCREEN}
struct U { blend: f32, reset: f32, _a: f32, _b: f32 };
@group(0) @binding(0) var cur: texture_2d<f32>;
@group(0) @binding(1) var hist: texture_2d<f32>;
@group(0) @binding(2) var<uniform> u: U;

fn ycocg(c: vec3f) -> vec3f {
  return vec3f(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b);
}
fn rgb(c: vec3f) -> vec3f { return vec3f(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let size = vec2i(textureDimensions(cur));
  let p = vec2i(in.pos.xy);
  let c = textureLoad(cur, p, 0).rgb;
  if (u.reset > 0.5) { return vec4f(c, 1.0); }
  var lo = vec3f(1e9);
  var hi = vec3f(-1e9);
  for (var dy = -1; dy <= 1; dy++) {
    for (var dx = -1; dx <= 1; dx++) {
      let q = clamp(p + vec2i(dx, dy), vec2i(0), size - 1);
      let y = ycocg(textureLoad(cur, q, 0).rgb);
      lo = min(lo, y);
      hi = max(hi, y);
    }
  }
  let h = rgb(clamp(ycocg(textureLoad(hist, p, 0).rgb), lo, hi));
  return vec4f(mix(h, c, u.blend), 1.0);
}
`;
