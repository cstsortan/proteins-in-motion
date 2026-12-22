/** WGSL for the deferred WebGPU renderer. See webgpu.ts for how the passes fit together. */

export const GLOBALS = /* wgsl */ `
struct Globals {
    view: mat4x4f,
    proj: mat4x4f,
    viewport: vec4f,   // width, height, 1/width, 1/height (full resolution)
    projInfo: vec4f,   // 1/P00, 1/P11, near, far
    fog: vec4f,        // start depth, end depth, strength, outline strength
    ao: vec4f,         // small radius, large radius, intensity, pixels per unit at depth 1
    bgCenter: vec4f,   // rgb, picture shift x (NDC)
    bgEdge: vec4f,     // rgb, picture shift y (NDC)
    ink: vec4f,
    accent: vec4f,
    light: vec4f,      // direction towards the light in view space, pixel ratio
};
@group(0) @binding(0) var<uniform> G: Globals;
`;

const GBUFFER_OUT = /* wgsl */ `
struct GBuffer {
    @location(0) albedo: vec4f,
    @location(1) normalDepth: vec4f,
};
`;

/** Spheres as camera-facing quads; the fragment shader intersects the eye ray with the sphere. */
export const SPHERE_SHADER = GLOBALS + GBUFFER_OUT + /* wgsl */ `
struct VSOut {
    @builtin(position) position: vec4f,
    @location(0) viewPos: vec3f,
    @location(1) @interpolate(flat) center: vec3f,
    @location(2) @interpolate(flat) radius: f32,
    @location(3) @interpolate(flat) color: vec4f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, @location(0) sphere: vec4f, @location(1) color: vec4f) -> VSOut {
    let corner = vec2f(f32(vi & 1u) * 2.0 - 1.0, f32((vi >> 1u) & 1u) * 2.0 - 1.0);
    let c = (G.view * vec4f(sphere.xyz, 1.0)).xyz;
    let r = sphere.w;
    // Quad on the plane touching the front of the sphere. Off-axis spheres project to
    // ellipses, so grow the quad by 1/cos^2 of the angle to the view axis.
    let zf = min(c.z + r, -0.01);
    let d2 = dot(c, c);
    let grow = clamp(d2 / max(c.z * c.z, 1e-4), 1.0, 4.0);
    let onPlane = c.xy * (zf / min(c.z, -0.01));
    var out: VSOut;
    out.viewPos = vec3f(onPlane + corner * r * grow, zf);
    out.position = G.proj * vec4f(out.viewPos, 1.0);
    out.center = c;
    out.radius = r;
    out.color = color;
    return out;
}

struct FSOut {
    @location(0) albedo: vec4f,
    @location(1) normalDepth: vec4f,
    @builtin(frag_depth) depth: f32,
};

@fragment
fn fs(in: VSOut) -> FSOut {
    let rd = normalize(in.viewPos);
    let b = dot(-in.center, rd);
    let h = b * b - (dot(in.center, in.center) - in.radius * in.radius);
    if (h < 0.0) { discard; }
    let t = -b - sqrt(h);
    if (t < G.projInfo.z) { discard; }
    let p = rd * t;
    let clip = G.proj * vec4f(p, 1.0);
    var out: FSOut;
    out.albedo = in.color;
    out.normalDepth = vec4f((p - in.center) / in.radius, -p.z);
    out.depth = clip.z / clip.w;
    return out;
}
`;

/** Sticks as 12-sided tubes built in the vertex shader from two end points. */
export const CYLINDER_SHADER = GLOBALS + GBUFFER_OUT + /* wgsl */ `
const SIDES = 12.0;

struct VSOut {
    @builtin(position) position: vec4f,
    @location(0) normal: vec3f,
    @location(1) depth: f32,
    @location(2) @interpolate(flat) color: vec4f,
};

@vertex
fn vs(@builtin(vertex_index) vi: u32, @location(0) a: vec4f, @location(1) b: vec4f, @location(2) color: vec4f) -> VSOut {
    let quad = vi / 6u;
    let k = vi % 6u;
    // Two triangles per side: (s,0) (s+1,0) (s,1) / (s,1) (s+1,0) (s+1,1)
    let ds = f32(u32(k == 1u || k == 4u || k == 5u));
    let t = f32(u32(k == 2u || k == 3u || k == 5u));
    let angle = (f32(quad) + ds) / SIDES * 6.2831853;
    let pa = (G.view * vec4f(a.xyz, 1.0)).xyz;
    let pb = (G.view * vec4f(b.xyz, 1.0)).xyz;
    let axis = normalize(pb - pa + vec3f(1e-6, 0.0, 0.0));
    let helper = select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(axis.z) > 0.9);
    let u = normalize(cross(axis, helper));
    let v = cross(axis, u);
    let n = cos(angle) * u + sin(angle) * v;
    let p = mix(pa, pb, t) + n * a.w;
    var out: VSOut;
    out.position = G.proj * vec4f(p, 1.0);
    out.normal = n;
    out.depth = -p.z;
    out.color = color;
    return out;
}

@fragment
fn fs(in: VSOut, @builtin(front_facing) front: bool) -> GBuffer {
    var out: GBuffer;
    out.albedo = in.color;
    out.normalDepth = vec4f(normalize(in.normal) * select(-1.0, 1.0, front), in.depth);
    return out;
}
`;

/** Ribbons and surfaces: plain indexed triangles. */
export const MESH_SHADER = GLOBALS + GBUFFER_OUT + /* wgsl */ `
struct VSOut {
    @builtin(position) position: vec4f,
    @location(0) normal: vec3f,
    @location(1) depth: f32,
    @location(2) color: vec4f,
};

@vertex
fn vs(@location(0) position: vec3f, @location(1) normal: vec3f, @location(2) color: vec4f) -> VSOut {
    let p = (G.view * vec4f(position, 1.0)).xyz;
    var out: VSOut;
    out.position = G.proj * vec4f(p, 1.0);
    out.normal = (G.view * vec4f(normal, 0.0)).xyz;
    out.depth = -p.z;
    out.color = color;
    return out;
}

@fragment
fn fs(in: VSOut, @builtin(front_facing) front: bool) -> GBuffer {
    var n = normalize(in.normal);
    // Meshes are drawn two-sided; make the normal face the viewer.
    if (!front) { n = -n; }
    var out: GBuffer;
    out.albedo = vec4f(in.color.rgb, step(0.5, in.color.a));
    out.normalDepth = vec4f(n, in.depth);
    return out;
}
`;

const FULLSCREEN_VS = /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
    let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
    return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const VIEW_POS = /* wgsl */ `
// Linear depth of a full-resolution pixel; empty pixels are pushed far away.
fn depthAt(p: vec2i) -> f32 {
    let size = vec2i(G.viewport.xy);
    let d = textureLoad(normalDepthTex, clamp(p, vec2i(0), size - vec2i(1)), 0).w;
    return select(d, 1e6, d <= 0.0);
}
fn viewPosAt(p: vec2i, depth: f32) -> vec3f {
    let ndc = vec2f((f32(p.x) + 0.5) * G.viewport.z * 2.0 - 1.0, 1.0 - (f32(p.y) + 0.5) * G.viewport.w * 2.0);
    return vec3f((ndc - vec2f(G.bgCenter.w, G.bgEdge.w)) * G.projInfo.xy * depth, -depth);
}
`;

/**
 * Scalable ambient obscurance (McGuire et al. 2012) at half resolution, at two scales:
 * a small radius for the creases between atoms and a large one for pockets and grooves.
 */
export const AO_SHADER = GLOBALS + /* wgsl */ `
@group(0) @binding(1) var normalDepthTex: texture_2d<f32>;
` + VIEW_POS + FULLSCREEN_VS + /* wgsl */ `
fn noise(p: vec2f) -> f32 {
    return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

fn obscurance(P: vec3f, N: vec3f, px: vec2i, radius: f32, taps: i32, spin: f32) -> f32 {
    let radiusPx = min(radius * G.ao.w / -P.z, 180.0);
    if (radiusPx < 1.0) { return 0.0; }
    let r2 = radius * radius;
    var sum = 0.0;
    for (var i = 0; i < taps; i++) {
        let a = (f32(i) + 0.5) / f32(taps);
        let angle = a * 6.2831853 * 3.0 + spin;
        let q = px + vec2i(vec2f(cos(angle), sin(angle)) * a * radiusPx);
        let Q = viewPosAt(q, depthAt(q));
        let v = Q - P;
        let vv = dot(v, v);
        let vn = dot(v, N);
        let f = max(r2 - vv, 0.0);
        sum += f * f * f * max((vn - 0.02 * radius) / (vv + 0.01), 0.0);
    }
    return sum * 5.0 / (r2 * r2 * r2 * f32(taps));
}

@fragment
fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
    let px = vec2i(frag.xy) * 2;
    let nd = textureLoad(normalDepthTex, px, 0);
    if (nd.w <= 0.0) { return vec4f(1.0); }
    let P = viewPosAt(px, nd.w);
    let N = normalize(nd.xyz);
    let spin = noise(frag.xy) * 6.2831853;
    let fine = obscurance(P, N, px, G.ao.x, 9, spin);
    let broad = obscurance(P, N, px, G.ao.y, 11, spin + 2.4);
    let ao = max(0.0, 1.0 - G.ao.z * (0.9 * fine + 1.25 * broad));
    return vec4f(ao, 0.0, 0.0, 1.0);
}
`;

/** Depth-aware separable blur of the half-resolution occlusion. */
export const BLUR_SHADER = GLOBALS + /* wgsl */ `
@group(0) @binding(1) var normalDepthTex: texture_2d<f32>;
@group(1) @binding(0) var aoTex: texture_2d<f32>;
@group(1) @binding(1) var<uniform> direction: vec4f;
` + FULLSCREEN_VS + /* wgsl */ `
@fragment
fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
    let p = vec2i(frag.xy);
    let size = vec2i(textureDimensions(aoTex));
    let d0 = textureLoad(normalDepthTex, p * 2, 0).w;
    if (d0 <= 0.0) { return vec4f(1.0); }
    let dir = vec2i(direction.xy);
    var sum = 0.0;
    var weight = 0.0;
    for (var i = -4; i <= 4; i++) {
        let q = clamp(p + dir * i, vec2i(0), size - vec2i(1));
        let d = textureLoad(normalDepthTex, q * 2, 0).w;
        let w = exp(-f32(i * i) / 12.0) * step(0.0001, d) * exp(-abs(d - d0) * 1.2);
        sum += textureLoad(aoTex, q, 0).r * w;
        weight += w;
    }
    return vec4f(sum / max(weight, 1e-4), 0.0, 0.0, 1.0);
}
`;

/** Lighting, outlines, selection rim, depth fog and the background. */
export const COMPOSITE_SHADER = GLOBALS + /* wgsl */ `
@group(0) @binding(1) var normalDepthTex: texture_2d<f32>;
@group(1) @binding(0) var albedoTex: texture_2d<f32>;
@group(1) @binding(1) var aoTex: texture_2d<f32>;
@group(1) @binding(2) var linearSampler: sampler;
` + VIEW_POS + FULLSCREEN_VS + /* wgsl */ `
fn background(uv: vec2f) -> vec3f {
    let aspect = G.viewport.x / G.viewport.y;
    // The glow sits behind the molecule, wherever the picture has been shifted to.
    let center = vec2f(0.5 + G.bgCenter.w * 0.5, 0.46 - G.bgEdge.w * 0.5);
    let t = length((uv - center) * vec2f(aspect, 1.0));
    return mix(G.bgCenter.rgb, G.bgEdge.rgb, smoothstep(0.05, 0.95, t));
}

// Half a level of fixed noise (interleaved gradient noise, Jimenez 2014). Without it the 8-bit
// target turns the soft background gradient into visible rings.
fn dither(p: vec2f) -> f32 {
    return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715)))) - 0.5;
}

@fragment
fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
    let px = vec2i(frag.xy);
    let uv = frag.xy * G.viewport.zw;
    let bg = background(uv);
    let nd = textureLoad(normalDepthTex, px, 0);
    let albedo = textureLoad(albedoTex, px, 0);
    let hit = nd.w > 0.0;
    let depth = select(1e6, nd.w, hit);

    // Depth discontinuities and selection boundaries around this pixel.
    let reach = max(1, i32(round(G.light.w * 0.75)));
    var nearest = depth;
    var flagEdge = 0.0;
    let offsets = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1));
    for (var i = 0; i < 4; i++) {
        let q = px + offsets[i] * reach;
        nearest = min(nearest, depthAt(q));
        let size = vec2i(G.viewport.xy);
        // The selection rim is a halo: drawn on the unselected pixels that border selected ones,
        // so the selected atoms keep their own colours.
        let r = clamp(px + offsets[i] * reach * 2, vec2i(0), size - vec2i(1));
        let other = textureLoad(albedoTex, r, 0);
        let otherHit = textureLoad(normalDepthTex, r, 0).w > 0.0;
        let mine = select(1.0, albedo.a, hit);
        let theirs = select(1.0, other.a, otherHit);
        flagEdge = max(flagEdge, step(0.5, mine) * (1.0 - step(0.5, theirs)));
    }
    // An outline is drawn on the pixel that lies behind a nearer object.
    // The threshold grows with the pixel footprint so slanted surfaces seen from afar stay clean.
    let gap = depth - nearest;
    let footprint = nearest * 2.0 * G.projInfo.y * G.viewport.w * f32(reach);
    let lo = max(0.35, footprint * 2.5);
    let edge = smoothstep(lo, lo * 4.0, gap) * G.fog.w;

    var color = bg;
    if (hit) {
        let P = viewPosAt(px, nd.w);
        let N = normalize(nd.xyz);
        let V = normalize(-P);
        let L = normalize(G.light.xyz);
        let ao = textureSampleLevel(aoTex, linearSampler, uv, 0.0).r;
        let wrap = clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0);
        let diffuse = wrap * wrap;
        let sky = N.y * 0.5 + 0.5;
        let ambient = mix(vec3f(0.60, 0.63, 0.70), vec3f(1.0, 1.0, 0.98), sky) * 0.56;
        let occl = ao * ao;
        color = albedo.rgb * (ambient * occl + vec3f(0.66) * diffuse * mix(1.0, occl, 0.55));
        let H = normalize(L + V);
        color += vec3f(pow(max(dot(N, H), 0.0), 36.0) * 0.07 * occl);
        // Grazing surfaces darken slightly, like an ink wash at the contour.
        let graze = pow(1.0 - max(dot(N, V), 0.0), 3.0);
        color *= 1.0 - 0.3 * graze;
        if (albedo.a < 0.5) { color = mix(color, G.accent.rgb, 0.06) * 1.06; }
        let f = clamp((nd.w - G.fog.x) / max(G.fog.y - G.fog.x, 1e-3), 0.0, 1.0);
        color = mix(color, bg, f * f * (3.0 - 2.0 * f) * G.fog.z);
    }
    color = mix(color, mix(G.ink.rgb, bg, 0.25), edge);
    color = mix(color, G.accent.rgb, flagEdge * 0.9);
    color += vec3f(dither(frag.xy) / 255.0);
    // Luma goes in alpha for the anti-aliasing pass.
    return vec4f(color, dot(color, vec3f(0.299, 0.587, 0.114)));
}
`;

/** FXAA (Lottes), compact variant: blends along detected luma edges. */
export const FXAA_SHADER = /* wgsl */ `
@group(0) @binding(0) var litTex: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
` + FULLSCREEN_VS + /* wgsl */ `
@fragment
fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
    let texel = 1.0 / vec2f(textureDimensions(litTex));
    let uv = frag.xy * texel;
    let m = textureSampleLevel(litTex, linearSampler, uv, 0.0);
    let nw = textureSampleLevel(litTex, linearSampler, uv + vec2f(-1.0, -1.0) * texel, 0.0).a;
    let ne = textureSampleLevel(litTex, linearSampler, uv + vec2f(1.0, -1.0) * texel, 0.0).a;
    let sw = textureSampleLevel(litTex, linearSampler, uv + vec2f(-1.0, 1.0) * texel, 0.0).a;
    let se = textureSampleLevel(litTex, linearSampler, uv + vec2f(1.0, 1.0) * texel, 0.0).a;
    let lo = min(m.a, min(min(nw, ne), min(sw, se)));
    let hi = max(m.a, max(max(nw, ne), max(sw, se)));
    if (hi - lo < max(0.03, hi * 0.08)) { return vec4f(m.rgb, 1.0); }
    var dir = vec2f(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
    let reduce = max((nw + ne + sw + se) * 0.03125, 0.0078125);
    dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), vec2f(-8.0), vec2f(8.0)) * texel;
    let a = 0.5 * (textureSampleLevel(litTex, linearSampler, uv + dir * (1.0 / 3.0 - 0.5), 0.0)
                 + textureSampleLevel(litTex, linearSampler, uv + dir * (2.0 / 3.0 - 0.5), 0.0));
    let b = a * 0.5 + 0.25 * (textureSampleLevel(litTex, linearSampler, uv + dir * -0.5, 0.0)
                            + textureSampleLevel(litTex, linearSampler, uv + dir * 0.5, 0.0));
    if (b.a < lo || b.a > hi) { return vec4f(a.rgb, 1.0); }
    return vec4f(b.rgb, 1.0);
}
`;
