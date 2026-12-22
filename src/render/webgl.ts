/**
 * WebGL 2 fallback for browsers without WebGPU. Same scene, same camera, simpler light:
 * one forward pass with soft shading and depth fog, no ambient occlusion or outlines.
 */
import type { OrbitCamera } from './camera';
import { DEFAULT_LOOK, type CylinderBuffer, type MeshBuffer, type RenderLook, type Renderer, type SphereBuffer } from './types';

const COMMON = /* glsl */ `#version 300 es
precision highp float;
uniform mat4 uView;
uniform mat4 uProj;
uniform vec4 uFog;        // start, end, strength, near
uniform vec4 uViewport;   // width, height, 1/width, 1/height
uniform vec3 uBgCenter;
uniform vec3 uBgEdge;
uniform vec3 uAccent;
`;

const SHADE = /* glsl */ `
vec3 background(vec2 uv) {
    float t = length((uv - vec2(0.5, 0.54)) * vec2(uViewport.x / uViewport.y, 1.0));
    return mix(uBgCenter, uBgEdge, smoothstep(0.05, 0.95, t));
}
vec3 shade(vec3 albedo, float flag, vec3 N, vec3 P) {
    vec3 V = normalize(-P);
    vec3 L = normalize(vec3(-0.42, 0.62, 0.66));
    float wrap = clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0);
    vec3 ambient = mix(vec3(0.60, 0.63, 0.70), vec3(1.0, 1.0, 0.98), N.y * 0.5 + 0.5) * 0.56;
    // Without real occlusion, darken surfaces that turn away from the viewer.
    float facing = max(dot(N, V), 0.0);
    vec3 color = albedo * (ambient * (0.55 + 0.45 * facing) + vec3(0.66) * wrap * wrap);
    color += vec3(pow(max(dot(N, normalize(L + V)), 0.0), 36.0) * 0.07);
    color *= 1.0 - 0.45 * pow(1.0 - facing, 3.0);
    // No halo pass in the fallback: selected atoms are tinted instead.
    if (flag < 0.5) color = mix(color, uAccent, 0.4);
    float f = clamp((-P.z - uFog.x) / max(uFog.y - uFog.x, 1e-3), 0.0, 1.0);
    return mix(color, background(gl_FragCoord.xy * uViewport.zw), f * f * (3.0 - 2.0 * f) * uFog.z);
}
`;

const SPHERE_VS = COMMON + /* glsl */ `
layout(location = 0) in vec4 aSphere;
layout(location = 1) in vec4 aColor;
out vec3 vViewPos;
flat out vec3 vCenter;
flat out float vRadius;
flat out vec4 vColor;
void main() {
    vec2 corner = vec2(float(gl_VertexID & 1) * 2.0 - 1.0, float((gl_VertexID >> 1) & 1) * 2.0 - 1.0);
    vec3 c = (uView * vec4(aSphere.xyz, 1.0)).xyz;
    float r = aSphere.w;
    float zf = min(c.z + r, -0.01);
    float grow = clamp(dot(c, c) / max(c.z * c.z, 1e-4), 1.0, 4.0);
    vViewPos = vec3(c.xy * (zf / min(c.z, -0.01)) + corner * r * grow, zf);
    gl_Position = uProj * vec4(vViewPos, 1.0);
    vCenter = c; vRadius = r; vColor = aColor;
}`;

const SPHERE_FS = COMMON + SHADE + /* glsl */ `
in vec3 vViewPos;
flat in vec3 vCenter;
flat in float vRadius;
flat in vec4 vColor;
out vec4 outColor;
void main() {
    vec3 rd = normalize(vViewPos);
    float b = dot(-vCenter, rd);
    float h = b * b - (dot(vCenter, vCenter) - vRadius * vRadius);
    if (h < 0.0) discard;
    float t = -b - sqrt(h);
    if (t < uFog.w) discard;
    vec3 p = rd * t;
    vec4 clip = uProj * vec4(p, 1.0);
    gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
    outColor = vec4(shade(vColor.rgb, vColor.a, (p - vCenter) / vRadius, p), 1.0);
}`;

const CYLINDER_VS = COMMON + /* glsl */ `
layout(location = 0) in vec4 aStart;
layout(location = 1) in vec4 aEnd;
layout(location = 2) in vec4 aColor;
out vec3 vNormal;
out vec3 vPos;
flat out vec4 vColor;
void main() {
    int quad = gl_VertexID / 6;
    int k = gl_VertexID % 6;
    float ds = float(k == 1 || k == 4 || k == 5);
    float t = float(k == 2 || k == 3 || k == 5);
    float angle = (float(quad) + ds) / 12.0 * 6.2831853;
    vec3 pa = (uView * vec4(aStart.xyz, 1.0)).xyz;
    vec3 pb = (uView * vec4(aEnd.xyz, 1.0)).xyz;
    vec3 axis = normalize(pb - pa + vec3(1e-6, 0.0, 0.0));
    vec3 helper = abs(axis.z) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0);
    vec3 u = normalize(cross(axis, helper));
    vec3 v = cross(axis, u);
    vNormal = cos(angle) * u + sin(angle) * v;
    vPos = mix(pa, pb, t) + vNormal * aStart.w;
    gl_Position = uProj * vec4(vPos, 1.0);
    vColor = aColor;
}`;

const MESH_VS = COMMON + /* glsl */ `
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
out vec3 vNormal;
out vec3 vPos;
flat out vec4 vColor;
void main() {
    vPos = (uView * vec4(aPosition, 1.0)).xyz;
    vNormal = (uView * vec4(aNormal, 0.0)).xyz;
    gl_Position = uProj * vec4(vPos, 1.0);
    vColor = aColor;
}`;

const SURFACE_FS = COMMON + SHADE + /* glsl */ `
in vec3 vNormal;
in vec3 vPos;
flat in vec4 vColor;
out vec4 outColor;
void main() {
    vec3 n = normalize(vNormal);
    if (!gl_FrontFacing) n = -n;
    outColor = vec4(shade(vColor.rgb, vColor.a, n, vPos), 1.0);
}`;

const BACKGROUND_VS = /* glsl */ `#version 300 es
void main() {
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0);
}`;
const BACKGROUND_FS = COMMON + SHADE + /* glsl */ `
out vec4 outColor;
void main() { outColor = vec4(background(gl_FragCoord.xy * uViewport.zw), 1.0); }`;

interface Program {
    program: WebGLProgram;
    uniforms: Record<string, WebGLUniformLocation | null>;
}

export class WebGLRenderer implements Renderer {
    readonly kind = 'webgl2' as const;
    look: RenderLook = { ...DEFAULT_LOOK };
    private width = 1;
    private height = 1;
    private readonly sphere: Program;
    private readonly cylinder: Program;
    private readonly mesh: Program;
    private readonly background: Program;
    private readonly sphereVao: WebGLVertexArrayObject;
    private readonly cylinderVao: WebGLVertexArrayObject;
    private readonly meshVao: WebGLVertexArrayObject;
    private readonly emptyVao: WebGLVertexArrayObject;
    private readonly buffers: Record<string, WebGLBuffer> = {};
    private sphereCount = 0;
    private cylinderCount = 0;
    private meshIndexCount = 0;

    static create(canvas: HTMLCanvasElement): WebGLRenderer | null {
        const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
        return gl ? new WebGLRenderer(gl) : null;
    }

    private constructor(private readonly gl: WebGL2RenderingContext) {
        this.sphere = this.link(SPHERE_VS, SPHERE_FS);
        this.cylinder = this.link(CYLINDER_VS, SURFACE_FS);
        this.mesh = this.link(MESH_VS, SURFACE_FS);
        this.background = this.link(BACKGROUND_VS, BACKGROUND_FS);
        for (const name of ['sphereData', 'sphereColors', 'cylinderData', 'cylinderColors', 'meshPositions', 'meshNormals', 'meshColors', 'meshIndices']) this.buffers[name] = gl.createBuffer()!;
        this.emptyVao = gl.createVertexArray()!;

        const attribute = (buffer: string, location: number, size: number, type: number, normalized: boolean, stride: number, offset: number, divisor: number): void => {
            gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers[buffer]);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, type, normalized, stride, offset);
            gl.vertexAttribDivisor(location, divisor);
        };
        this.sphereVao = gl.createVertexArray()!;
        gl.bindVertexArray(this.sphereVao);
        attribute('sphereData', 0, 4, gl.FLOAT, false, 16, 0, 1);
        attribute('sphereColors', 1, 4, gl.UNSIGNED_BYTE, true, 4, 0, 1);
        this.cylinderVao = gl.createVertexArray()!;
        gl.bindVertexArray(this.cylinderVao);
        attribute('cylinderData', 0, 4, gl.FLOAT, false, 32, 0, 1);
        attribute('cylinderData', 1, 4, gl.FLOAT, false, 32, 16, 1);
        attribute('cylinderColors', 2, 4, gl.UNSIGNED_BYTE, true, 4, 0, 1);
        this.meshVao = gl.createVertexArray()!;
        gl.bindVertexArray(this.meshVao);
        attribute('meshPositions', 0, 3, gl.FLOAT, false, 12, 0, 0);
        attribute('meshNormals', 1, 3, gl.FLOAT, false, 12, 0, 0);
        attribute('meshColors', 2, 4, gl.UNSIGNED_BYTE, true, 4, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.meshIndices);
        gl.bindVertexArray(null);
    }

    private link(vs: string, fs: string): Program {
        const { gl } = this;
        const compile = (type: number, source: string): WebGLShader => {
            const shader = gl.createShader(type)!;
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`Shader failed to compile: ${gl.getShaderInfoLog(shader)}`);
            return shader;
        };
        const program = gl.createProgram()!;
        gl.attachShader(program, compile(gl.VERTEX_SHADER, vs));
        gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fs));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`Program failed to link: ${gl.getProgramInfoLog(program)}`);
        const uniforms: Program['uniforms'] = {};
        for (const name of ['uView', 'uProj', 'uFog', 'uViewport', 'uBgCenter', 'uBgEdge', 'uAccent']) uniforms[name] = gl.getUniformLocation(program, name);
        return { program, uniforms };
    }

    private upload(name: string, target: number, data: ArrayBufferView, byteLength: number): void {
        const { gl } = this;
        gl.bindBuffer(target, this.buffers[name]);
        gl.bufferData(target, new Uint8Array(data.buffer, data.byteOffset, byteLength), gl.DYNAMIC_DRAW);
    }

    setSpheres(buffer: SphereBuffer | null): void {
        this.sphereCount = buffer?.count ?? 0;
        if (!buffer || buffer.count === 0) return;
        this.upload('sphereData', this.gl.ARRAY_BUFFER, buffer.data, buffer.count * 16);
        this.upload('sphereColors', this.gl.ARRAY_BUFFER, buffer.colors, buffer.count * 4);
    }

    setCylinders(buffer: CylinderBuffer | null): void {
        this.cylinderCount = buffer?.count ?? 0;
        if (!buffer || buffer.count === 0) return;
        this.upload('cylinderData', this.gl.ARRAY_BUFFER, buffer.data, buffer.count * 32);
        this.upload('cylinderColors', this.gl.ARRAY_BUFFER, buffer.colors, buffer.count * 4);
    }

    setMesh(buffer: MeshBuffer | null): void {
        this.meshIndexCount = buffer?.indexCount ?? 0;
        if (!buffer || buffer.indexCount === 0) return;
        const { gl } = this;
        this.upload('meshPositions', gl.ARRAY_BUFFER, buffer.positions, buffer.vertexCount * 12);
        this.upload('meshNormals', gl.ARRAY_BUFFER, buffer.normals, buffer.vertexCount * 12);
        this.upload('meshColors', gl.ARRAY_BUFFER, buffer.colors, buffer.vertexCount * 4);
        gl.bindVertexArray(this.meshVao);
        this.upload('meshIndices', gl.ELEMENT_ARRAY_BUFFER, buffer.indices, buffer.indexCount * 4);
        gl.bindVertexArray(null);
    }

    resize(width: number, height: number): void {
        this.width = Math.max(2, Math.floor(width));
        this.height = Math.max(2, Math.floor(height));
    }

    private use(p: Program, camera: OrbitCamera): void {
        const { gl, look } = this;
        gl.useProgram(p.program);
        gl.uniformMatrix4fv(p.uniforms.uView, false, camera.view);
        gl.uniformMatrix4fv(p.uniforms.uProj, false, camera.proj);
        const d = camera.pose.distance, r = camera.sceneRadius;
        gl.uniform4f(p.uniforms.uFog, d - r * 0.35, d + r * 1.5, look.fog, camera.near);
        gl.uniform4f(p.uniforms.uViewport, this.width, this.height, 1 / this.width, 1 / this.height);
        gl.uniform3fv(p.uniforms.uBgCenter, look.backgroundCenter);
        gl.uniform3fv(p.uniforms.uBgEdge, look.backgroundEdge);
        gl.uniform3fv(p.uniforms.uAccent, look.accent);
    }

    render(camera: OrbitCamera): void {
        const { gl } = this;
        camera.updateMatrices(this.width / this.height);
        gl.viewport(0, 0, this.width, this.height);
        gl.clearDepth(1);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.CULL_FACE);

        gl.disable(gl.DEPTH_TEST);
        this.use(this.background, camera);
        gl.bindVertexArray(this.emptyVao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        if (this.meshIndexCount > 0) {
            this.use(this.mesh, camera);
            gl.bindVertexArray(this.meshVao);
            gl.drawElements(gl.TRIANGLES, this.meshIndexCount, gl.UNSIGNED_INT, 0);
        }
        if (this.cylinderCount > 0) {
            this.use(this.cylinder, camera);
            gl.bindVertexArray(this.cylinderVao);
            gl.drawArraysInstanced(gl.TRIANGLES, 0, 72, this.cylinderCount);
        }
        if (this.sphereCount > 0) {
            this.use(this.sphere, camera);
            gl.bindVertexArray(this.sphereVao);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.sphereCount);
        }
        gl.bindVertexArray(null);
    }

    destroy(): void {
        const { gl } = this;
        Object.values(this.buffers).forEach(b => gl.deleteBuffer(b));
        for (const p of [this.sphere, this.cylinder, this.mesh, this.background]) gl.deleteProgram(p.program);
    }
}
