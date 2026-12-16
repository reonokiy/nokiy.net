import { hash2 } from "@vgpu/wgsl-std/hash";
import { simplex3d } from "@vgpu/wgsl-std/noise/simplex";

struct Uniforms {
  resolution: vec2f,
  time: f32,
  dpr: f32,
  dotColor: vec3f,
  cols: f32,
  pointer: vec2f,
  pointerStrength: f32,
  windSway: f32,
  rippleOrigin: vec2f,
  rippleAge: f32,
  windPhase: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;

struct VertexOut {
  @builtin(position) position: vec4f,
  @location(0) localPos: vec2f,
  @location(1) @interpolate(flat) alpha: f32,
  @location(2) @interpolate(flat) aa: f32,
}

const SCALE: f32 = 200.0;
const LENGTH: f32 = 5.0;
const SPACING: f32 = 15.0;
const TWO_PI: f32 = 6.28318530718;
const DOT_RADIUS: f32 = 1.0;
const POINTER_RADIUS: f32 = 104.0;
const RIPPLE_SPEED: f32 = 240.0;

@vertex
fn vs_main(
  @builtin(vertex_index) vertexIndex: u32,
  @builtin(instance_index) instanceIndex: u32,
) -> VertexOut {
  let cols = max(u32(u.cols), 1u);
  let cell = vec2f(f32(instanceIndex % cols), f32(instanceIndex / cols));
  let anchor = cell * SPACING - vec2f(SPACING * 0.5);
  let samplePos = (anchor + vec2f(u.windPhase, 0.0)) / SCALE;
  let rad = (simplex3d(vec3f(samplePos, u.time)) - 0.5) * TWO_PI;
  let len = (simplex3d(vec3f(samplePos, u.time * 2.0)) + 0.5) * LENGTH;
  var dotPos = anchor + vec2f(cos(rad), sin(rad)) * len;
  let baseOpacity = hash2(cell + vec2f(17.0, 31.0)).x * 0.5 + 0.5;
  var alpha = (abs(cos(rad)) * 0.8 + 0.2) * baseOpacity;

  // Gentle horizontal breeze sway driven by route transitions.
  dotPos.x = dotPos.x + u.windSway * (0.6 + 0.4 * baseOpacity);

  // Subtle pointer repulsion & breathing highlight on desktop fine pointers.
  if (u.pointerStrength > 0.001) {
    let fromPtr = dotPos - u.pointer;
    let distPtr = length(fromPtr);
    if (distPtr < POINTER_RADIUS && distPtr > 0.001) {
      let falloff = 1.0 - smoothstep(0.0, POINTER_RADIUS, distPtr);
      let push = falloff * falloff * 5.2 * u.pointerStrength;
      dotPos = dotPos + (fromPtr / distPtr) * push;
      alpha = min(1.0, alpha + falloff * 0.22 * u.pointerStrength);
    }
  }

  // Subtle expanding monochrome click ripple.
  if (u.rippleAge >= 0.0 && u.rippleAge < 1.0) {
    let fromRipple = dotPos - u.rippleOrigin;
    let distRipple = length(fromRipple);
    let ringRadius = u.rippleAge * RIPPLE_SPEED;
    let ringDelta = abs(distRipple - ringRadius);
    if (ringDelta < 52.0 && distRipple > 0.001) {
      let decay = (1.0 - u.rippleAge) * (1.0 - u.rippleAge);
      let band = exp(-ringDelta * 0.075) * decay;
      dotPos = dotPos + (fromRipple / distRipple) * (band * 3.4);
      alpha = min(1.0, alpha + band * 0.16);
    }
  }

  let aa = max(0.65 / max(u.dpr, 1.0), 0.45);
  let halfExtent = DOT_RADIUS + aa + 0.5;

  var corners = array<vec2f, 4>(
    vec2f(-1.0, -1.0),
    vec2f(1.0, -1.0),
    vec2f(-1.0, 1.0),
    vec2f(1.0, 1.0),
  );
  let localPos = corners[vertexIndex] * halfExtent;
  let worldPos = dotPos + localPos;
  let ndc = vec2f(
    (worldPos.x / max(u.resolution.x, 1.0)) * 2.0 - 1.0,
    1.0 - (worldPos.y / max(u.resolution.y, 1.0)) * 2.0,
  );

  var out: VertexOut;
  out.position = vec4f(ndc, 0.0, 1.0);
  out.localPos = localPos;
  out.alpha = alpha;
  out.aa = aa;
  return out;
}

@fragment
fn fs_main(input: VertexOut) -> @location(0) vec4f {
  let dist = length(input.localPos);
  let coverage = 1.0 - smoothstep(DOT_RADIUS - input.aa, DOT_RADIUS + input.aa, dist);
  let a = input.alpha * coverage;
  if (a <= 0.001) {
    discard;
  }
  return vec4f(u.dotColor * a, a);
}
