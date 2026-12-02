import { FULLSCREEN, GRAIN_WGSL } from './common';

/**
 * Final composite (CLAUDE.md 7.5): exposure, bloom blend, faint chromatic aberration, AgX, the
 * charcoal base (#0E0F11, never pure black, kept flat) screen-blended under the image, 4 % vignette
 * on the image only, optional bloom tail cut, film
 * grain, outro fade, blue-noise dither for the output bit depth. Output is display-encoded sRGB.
 */
export const COMPOSITE_WGSL = /* wgsl */ `
${FULLSCREEN}
${GRAIN_WGSL}
struct U {
  exposure: f32, bloom: f32, ca: f32, vignette: f32,
  grain: f32, dither: f32, fade: f32, frame: f32,
  base: vec4f,
  noiseSize: f32, bloomNorm: f32, bloomFloor: f32, _c: f32,
};
@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var bloomTex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var noise: texture_2d<f32>;
@group(0) @binding(4) var<uniform> u: U;

const AGX_IN = mat3x3f(
  vec3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051),
  vec3f(0.0784335999999992, 0.878468636469772, 0.0784336),
  vec3f(0.0792237451477643, 0.0791661274605434, 0.879142973793104));
const AGX_OUT = mat3x3f(
  vec3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438),
  vec3f(-0.0980208811401368, 1.15190312990417, -0.0980434501171241),
  vec3f(-0.0990297440797205, -0.0989611768448433, 1.15107367264116));

fn agxContrast(x: vec3f) -> vec3f {
  let x2 = x * x; let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
fn agx(c: vec3f) -> vec3f {
  let minEv = -12.47393; let maxEv = 4.026069;
  var v = AGX_IN * c;
  v = clamp((log2(max(v, vec3f(1e-10))) - minEv) / (maxEv - minEv), vec3f(0.0), vec3f(1.0));
  v = AGX_OUT * agxContrast(v);
  return pow(max(v, vec3f(0.0)), vec3f(2.2));
}
fn srgb(x: vec3f) -> vec3f {
  let c = clamp(x, vec3f(0.0), vec3f(1.0));
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}
fn linear(x: vec3f) -> vec3f {
  return select(pow((x + 0.055) / 1.055, vec3f(2.4)), x / 12.92, x <= vec3f(0.04045));
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f {
  let uv = in.uv;
  let d = uv - 0.5;
  // Chromatic aberration: red and blue sampled a hair apart radially (faint, 7.5).
  let off = d * u.ca;
  var c = vec3f(
    textureSampleLevel(hdr, samp, uv + off, 0.0).r,
    textureSampleLevel(hdr, samp, uv, 0.0).g,
    textureSampleLevel(hdr, samp, uv - off, 0.0).b);
  var b = textureSampleLevel(bloomTex, samp, uv, 0.0).rgb * u.bloomNorm;
  // Bloom tail cut (per scene): the faintest, widest part of the glow fades out smoothly instead
  // of spreading over the dark field, where YouTube's re-encode turns it into blocky steps (O5,
  // Card 20). 0 = off.
  if (u.bloomFloor > 0.0) {
    let bl = max(b.r, max(b.g, b.b)) * u.bloom;
    b *= smoothstep(u.bloomFloor, 3.0 * u.bloomFloor, bl);
  }
  c = mix(c, b, u.bloom) * u.exposure;
  var disp = agx(c);
  // Vignette darkens the image, not the base: the charcoal stays perfectly flat corner to corner
  // (a 1-level step there bands after YouTube's re-encode, Card 20).
  let v = 1.0 - u.vignette * smoothstep(0.35, 0.85, length(d * vec2f(1.0, 0.8)) * 1.25);
  disp *= v;
  // Screen-blend over the charcoal base: emission 0 shows exactly #0E0F11.
  let base = linear(u.base.rgb);
  disp = 1.0 - (1.0 - disp) * (1.0 - base);
  // Outro fade towards the base.
  disp = mix(disp, base, u.fade);
  var o = srgb(disp);
  // Film grain (fine + coarse, shadow floor - GRAIN_WGSL) + blue-noise dither.
  o = filmGrain(in.pos.xy, u.frame, o, u.grain);
  let n = textureLoad(noise, vec2i(in.pos.xy) % vec2i(i32(u.noiseSize)), 0).r;
  let nt = fract(n + u.frame * 0.618034);
  o += (nt - 0.5) * u.dither;
  return vec4f(clamp(o, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;
