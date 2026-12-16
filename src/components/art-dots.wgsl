import { fullscreenTriangleClip, fullscreenTriangleUv } from "@vgpu/wgsl-std/fullscreen";
import { hash2 } from "@vgpu/wgsl-std/hash";
import { simplex3d } from "@vgpu/wgsl-std/noise/simplex";

struct Uniforms {
  resolution: vec2f,
  time: f32,
  dpr: f32,
  dotColor: vec3f,
  _pad: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;

struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

const SCALE: f32 = 200.0;
const LENGTH: f32 = 5.0;
const SPACING: f32 = 15.0;
const TWO_PI: f32 = 6.28318530718;
const DOT_RADIUS: f32 = 1.0;
// Max displacement is (1 + 0.5) * LENGTH = 7.5px plus ~1.7px dot radius + AA feather.
const MAX_REACH_SQ: f32 = 90.25;

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOut {
  var out: VertexOut;
  let clip = fullscreenTriangleClip(vertexIndex);
  out.position = clip;
  out.uv = fullscreenTriangleUv(clip.xy);
  return out;
}

@fragment
fn fs_main(input: VertexOut) -> @location(0) vec4f {
  let pos = input.uv * u.resolution;
  let aa = max(0.65 / max(u.dpr, 1.0), 0.45);
  let baseCell = floor(pos / SPACING + vec2f(1.0));

  var totalAlpha: f32 = 0.0;

  for (var oy: i32 = -1; oy <= 1; oy = oy + 1) {
    for (var ox: i32 = -1; ox <= 1; ox = ox + 1) {
      let cell = baseCell + vec2f(f32(ox), f32(oy));
      let anchor = cell * SPACING - vec2f(SPACING * 0.5);
      let toAnchor = pos - anchor;

      if (dot(toAnchor, toAnchor) > MAX_REACH_SQ) {
        continue;
      }

      let samplePos = anchor / SCALE;
      let rad = (simplex3d(vec3f(samplePos, u.time)) - 0.5) * TWO_PI;
      let len = (simplex3d(vec3f(samplePos, u.time * 2.0)) + 0.5) * LENGTH;
      let dotPos = anchor + vec2f(cos(rad), sin(rad)) * len;
      let dist = length(pos - dotPos);
      let coverage = 1.0 - smoothstep(DOT_RADIUS - aa, DOT_RADIUS + aa, dist);

      if (coverage > 0.0) {
        let baseOpacity = hash2(cell + vec2f(17.0, 31.0)).x * 0.5 + 0.5;
        let dotAlpha = (abs(cos(rad)) * 0.8 + 0.2) * baseOpacity * coverage;
        totalAlpha = totalAlpha + dotAlpha * (1.0 - totalAlpha);
      }
    }
  }

  return vec4f(u.dotColor * totalAlpha, totalAlpha);
}
