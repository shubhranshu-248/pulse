import { FULLSCREEN } from './common';

/**
 * Physically based bloom (Jimenez 2014, "Next generation post processing in Call of Duty: AW"):
 * 13-tap downsample (Karis average on the first mip against fireflies), 3x3 tent upsample added
 * into the level above. No threshold - bloom is an energy-conserving blend in the composite.
 */
export const BLOOM_DOWN_WGSL = /* wgsl */ `
${FULLSCREEN}
struct U { texel: vec2f, karis: f32, _a: f32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> u: U;

fn s(uv: vec2f, o: vec2f) -> vec3f { return textureSampleLevel(src, samp, uv + o * u.texel, 0.0).rgb; }
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn kw(c: vec3f) -> f32 { return 1.0 / (1.0 + luma(c)); }

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let a = s(uv, vec2f(-2.0, -2.0)); let b = s(uv, vec2f(0.0, -2.0)); let c = s(uv, vec2f(2.0, -2.0));
  let d = s(uv, vec2f(-2.0, 0.0));  let e = s(uv, vec2f(0.0, 0.0));  let f = s(uv, vec2f(2.0, 0.0));
  let g = s(uv, vec2f(-2.0, 2.0));  let h = s(uv, vec2f(0.0, 2.0));  let i = s(uv, vec2f(2.0, 2.0));
  let j = s(uv, vec2f(-1.0, -1.0)); let k = s(uv, vec2f(1.0, -1.0));
  let l = s(uv, vec2f(-1.0, 1.0));  let m = s(uv, vec2f(1.0, 1.0));
  if (u.karis > 0.5) {
    let g0 = (a + b + d + e) * 0.25; let g1 = (b + c + e + f) * 0.25;
    let g2 = (d + e + g + h) * 0.25; let g3 = (e + f + h + i) * 0.25;
    let g4 = (j + k + l + m) * 0.25;
    let w0 = kw(g0) * 0.125; let w1 = kw(g1) * 0.125; let w2 = kw(g2) * 0.125; let w3 = kw(g3) * 0.125; let w4 = kw(g4) * 0.5;
    return vec4f((g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
  }
  var o = e * 0.125;
  o += (a + c + g + i) * 0.03125;
  o += (b + d + f + h) * 0.0625;
  o += (j + k + l + m) * 0.125;
  return vec4f(o, 1.0);
}
`;

export const BLOOM_UP_WGSL = /* wgsl */ `
${FULLSCREEN}
struct U { texel: vec2f, radius: f32, _a: f32 };
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> u: U;

fn s(uv: vec2f, o: vec2f) -> vec3f { return textureSampleLevel(src, samp, uv + o * u.texel * u.radius, 0.0).rgb; }

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  var o = s(uv, vec2f(0.0, 0.0)) * 4.0;
  o += (s(uv, vec2f(-1.0, 0.0)) + s(uv, vec2f(1.0, 0.0)) + s(uv, vec2f(0.0, -1.0)) + s(uv, vec2f(0.0, 1.0))) * 2.0;
  o += s(uv, vec2f(-1.0, -1.0)) + s(uv, vec2f(1.0, -1.0)) + s(uv, vec2f(-1.0, 1.0)) + s(uv, vec2f(1.0, 1.0));
  return vec4f(o / 16.0, 1.0);
}
`;
