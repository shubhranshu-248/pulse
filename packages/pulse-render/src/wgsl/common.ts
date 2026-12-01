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
