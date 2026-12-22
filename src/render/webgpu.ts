/**
 * Deferred WebGPU renderer.
 *
 *   1. geometry  spheres (ray-cast impostors), sticks and meshes write albedo,
 *                view-space normal and linear depth
 *   2. occlusion two-scale ambient obscurance at half resolution, then a depth-aware blur
 *   3. composite soft lighting, ink outlines, selection rim, depth fog, background
 *   4. FXAA      to the canvas
 */
import type { OrbitCamera } from './camera';
import { DEFAULT_LOOK, type CylinderBuffer, type MeshBuffer, type RenderLook, type Renderer, type SphereBuffer } from './types';
import { AO_SHADER, BLUR_SHADER, COMPOSITE_SHADER, CYLINDER_SHADER, FXAA_SHADER, MESH_SHADER, SPHERE_SHADER } from './webgpu-shaders';

const GLOBALS_SIZE = 272;
const CYLINDER_VERTICES = 12 * 6;

interface GrowBuffer {
    buffer: GPUBuffer | null;
    capacity: number;
}

export class WebGPURenderer implements Renderer {
    readonly kind = 'webgpu' as const;
    look: RenderLook = { ...DEFAULT_LOOK };

    private width = 1;
    private height = 1;
    private readonly globals: GPUBuffer;
    private readonly globalsData = new Float32Array(GLOBALS_SIZE / 4);
    private readonly sampler: GPUSampler;

    private readonly spherePipeline: GPURenderPipeline;
    private readonly cylinderPipeline: GPURenderPipeline;
    private readonly meshPipeline: GPURenderPipeline;
    private readonly aoPipeline: GPURenderPipeline;
    private readonly blurPipeline: GPURenderPipeline;
    private readonly compositePipeline: GPURenderPipeline;
    private readonly fxaaPipeline: GPURenderPipeline;
    private readonly globalsOnlyLayout: GPUBindGroupLayout;
    private readonly globalsDepthLayout: GPUBindGroupLayout;
    private readonly globalsGroup: GPUBindGroup;
    private readonly blurDirections: [GPUBuffer, GPUBuffer];

    private targets: {
        albedo: GPUTexture; normalDepth: GPUTexture; depth: GPUTexture; aoA: GPUTexture; aoB: GPUTexture; lit: GPUTexture;
        globalsDepthGroup: GPUBindGroup; blurGroups: [GPUBindGroup, GPUBindGroup]; compositeGroup: GPUBindGroup; fxaaGroup: GPUBindGroup;
    } | null = null;

    private sphereCount = 0;
    private readonly sphereData: GrowBuffer = { buffer: null, capacity: 0 };
    private readonly sphereColors: GrowBuffer = { buffer: null, capacity: 0 };
    private cylinderCount = 0;
    private readonly cylinderData: GrowBuffer = { buffer: null, capacity: 0 };
    private readonly cylinderColors: GrowBuffer = { buffer: null, capacity: 0 };
    private meshIndexCount = 0;
    private readonly meshPositions: GrowBuffer = { buffer: null, capacity: 0 };
    private readonly meshNormals: GrowBuffer = { buffer: null, capacity: 0 };
    private readonly meshColors: GrowBuffer = { buffer: null, capacity: 0 };
    private readonly meshIndices: GrowBuffer = { buffer: null, capacity: 0 };

    static async create(canvas: HTMLCanvasElement): Promise<WebGPURenderer | null> {
        if (!('gpu' in navigator)) return null;
        const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) return null;
        const device = await adapter.requestDevice();
        const context = canvas.getContext('webgpu');
        if (!context) return null;
        const format = navigator.gpu.getPreferredCanvasFormat();
        context.configure({ device, format, alphaMode: 'opaque' });
        return new WebGPURenderer(device, context, format);
    }

    private constructor(private readonly device: GPUDevice, private readonly context: GPUCanvasContext, format: GPUTextureFormat) {
        this.globals = device.createBuffer({ size: GLOBALS_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

        const uniformEntry: GPUBindGroupLayoutEntry = { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} };
        const textureEntry = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } });
        this.globalsOnlyLayout = device.createBindGroupLayout({ entries: [uniformEntry] });
        this.globalsDepthLayout = device.createBindGroupLayout({ entries: [uniformEntry, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } }] });
        this.globalsGroup = device.createBindGroup({ layout: this.globalsOnlyLayout, entries: [{ binding: 0, resource: { buffer: this.globals } }] });

        const gbufferTargets: GPUColorTargetState[] = [{ format: 'rgba8unorm' }, { format: 'rgba16float' }];
        const depthStencil: GPUDepthStencilState = { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' };
        const geometryLayout = device.createPipelineLayout({ bindGroupLayouts: [this.globalsOnlyLayout] });
        const geometry = (code: string, buffers: GPUVertexBufferLayout[], topology: GPUPrimitiveTopology): GPURenderPipeline => {
            const module = device.createShaderModule({ code });
            return device.createRenderPipeline({
                layout: geometryLayout,
                vertex: { module, entryPoint: 'vs', buffers },
                fragment: { module, entryPoint: 'fs', targets: gbufferTargets },
                primitive: { topology, cullMode: 'none' },
                depthStencil,
            });
        };
        const instanced = (arrayStride: number, attributes: GPUVertexAttribute[]): GPUVertexBufferLayout => ({ arrayStride, stepMode: 'instance', attributes });
        this.spherePipeline = geometry(SPHERE_SHADER, [
            instanced(16, [{ shaderLocation: 0, offset: 0, format: 'float32x4' }]),
            instanced(4, [{ shaderLocation: 1, offset: 0, format: 'unorm8x4' }]),
        ], 'triangle-strip');
        this.cylinderPipeline = geometry(CYLINDER_SHADER, [
            instanced(32, [{ shaderLocation: 0, offset: 0, format: 'float32x4' }, { shaderLocation: 1, offset: 16, format: 'float32x4' }]),
            instanced(4, [{ shaderLocation: 2, offset: 0, format: 'unorm8x4' }]),
        ], 'triangle-list');
        this.meshPipeline = geometry(MESH_SHADER, [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
            { arrayStride: 4, attributes: [{ shaderLocation: 2, offset: 0, format: 'unorm8x4' }] },
        ], 'triangle-list');

        const fullscreen = (code: string, layouts: GPUBindGroupLayout[], target: GPUTextureFormat): GPURenderPipeline => {
            const module = device.createShaderModule({ code });
            return device.createRenderPipeline({
                layout: device.createPipelineLayout({ bindGroupLayouts: layouts }),
                vertex: { module, entryPoint: 'vs' },
                fragment: { module, entryPoint: 'fs', targets: [{ format: target }] },
                primitive: { topology: 'triangle-list' },
            });
        };
        const blurLayout = device.createBindGroupLayout({ entries: [textureEntry(0), { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: {} }] });
        const compositeLayout = device.createBindGroupLayout({ entries: [textureEntry(0), textureEntry(1), { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
        const fxaaLayout = device.createBindGroupLayout({ entries: [textureEntry(0), { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
        this.aoPipeline = fullscreen(AO_SHADER, [this.globalsDepthLayout], 'r8unorm');
        this.blurPipeline = fullscreen(BLUR_SHADER, [this.globalsDepthLayout, blurLayout], 'r8unorm');
        this.compositePipeline = fullscreen(COMPOSITE_SHADER, [this.globalsDepthLayout, compositeLayout], 'rgba8unorm');
        this.fxaaPipeline = fullscreen(FXAA_SHADER, [fxaaLayout], format);

        const direction = (x: number, y: number): GPUBuffer => {
            const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            device.queue.writeBuffer(buffer, 0, new Float32Array([x, y, 0, 0]));
            return buffer;
        };
        this.blurDirections = [direction(1, 0), direction(0, 1)];
    }

    resize(width: number, height: number): void {
        width = Math.max(2, Math.floor(width));
        height = Math.max(2, Math.floor(height));
        if (this.targets && width === this.width && height === this.height) return;
        this.width = width;
        this.height = height;
        this.destroyTargets();
        const { device } = this;
        const target = (format: GPUTextureFormat, w = width, h = height): GPUTexture =>
            device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
        const halfW = Math.ceil(width / 2), halfH = Math.ceil(height / 2);
        const albedo = target('rgba8unorm'), normalDepth = target('rgba16float'), depth = target('depth24plus');
        const aoA = target('r8unorm', halfW, halfH), aoB = target('r8unorm', halfW, halfH), lit = target('rgba8unorm');
        const globalsDepthGroup = device.createBindGroup({
            layout: this.globalsDepthLayout,
            entries: [{ binding: 0, resource: { buffer: this.globals } }, { binding: 1, resource: normalDepth.createView() }],
        });
        const blurGroup = (source: GPUTexture, direction: GPUBuffer): GPUBindGroup => device.createBindGroup({
            layout: this.blurPipeline.getBindGroupLayout(1),
            entries: [{ binding: 0, resource: source.createView() }, { binding: 1, resource: { buffer: direction } }],
        });
        const compositeGroup = device.createBindGroup({
            layout: this.compositePipeline.getBindGroupLayout(1),
            entries: [{ binding: 0, resource: albedo.createView() }, { binding: 1, resource: aoA.createView() }, { binding: 2, resource: this.sampler }],
        });
        const fxaaGroup = device.createBindGroup({
            layout: this.fxaaPipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: lit.createView() }, { binding: 1, resource: this.sampler }],
        });
        this.targets = {
            albedo, normalDepth, depth, aoA, aoB, lit, globalsDepthGroup,
            blurGroups: [blurGroup(aoA, this.blurDirections[0]), blurGroup(aoB, this.blurDirections[1])],
            compositeGroup, fxaaGroup,
        };
    }

    private upload(slot: GrowBuffer, data: ArrayBufferView, byteLength: number, usage: GPUBufferUsageFlags): GPUBuffer {
        if (!slot.buffer || slot.capacity < byteLength) {
            slot.buffer?.destroy();
            slot.capacity = Math.max(1024, Math.ceil(byteLength * 1.25 / 4) * 4);
            slot.buffer = this.device.createBuffer({ size: slot.capacity, usage: usage | GPUBufferUsage.COPY_DST });
        }
        // writeBuffer needs a multiple of 4 bytes; every caller's data already is.
        this.device.queue.writeBuffer(slot.buffer, 0, data.buffer, data.byteOffset, byteLength);
        return slot.buffer;
    }

    setSpheres(buffer: SphereBuffer | null): void {
        this.sphereCount = buffer?.count ?? 0;
        if (!buffer || buffer.count === 0) return;
        this.upload(this.sphereData, buffer.data, buffer.count * 16, GPUBufferUsage.VERTEX);
        this.upload(this.sphereColors, buffer.colors, buffer.count * 4, GPUBufferUsage.VERTEX);
    }

    setCylinders(buffer: CylinderBuffer | null): void {
        this.cylinderCount = buffer?.count ?? 0;
        if (!buffer || buffer.count === 0) return;
        this.upload(this.cylinderData, buffer.data, buffer.count * 32, GPUBufferUsage.VERTEX);
        this.upload(this.cylinderColors, buffer.colors, buffer.count * 4, GPUBufferUsage.VERTEX);
    }

    setMesh(buffer: MeshBuffer | null): void {
        this.meshIndexCount = buffer?.indexCount ?? 0;
        if (!buffer || buffer.indexCount === 0) return;
        this.upload(this.meshPositions, buffer.positions, buffer.vertexCount * 12, GPUBufferUsage.VERTEX);
        this.upload(this.meshNormals, buffer.normals, buffer.vertexCount * 12, GPUBufferUsage.VERTEX);
        this.upload(this.meshColors, buffer.colors, buffer.vertexCount * 4, GPUBufferUsage.VERTEX);
        this.upload(this.meshIndices, buffer.indices, buffer.indexCount * 4, GPUBufferUsage.INDEX);
    }

    private writeGlobals(camera: OrbitCamera): void {
        const g = this.globalsData, { look } = this;
        g.set(camera.view, 0);
        g.set(camera.proj, 16);
        g.set([this.width, this.height, 1 / this.width, 1 / this.height], 32);
        g.set([1 / camera.proj[0], 1 / camera.proj[5], camera.near, camera.far], 36);
        const d = camera.pose.distance, r = camera.sceneRadius;
        g.set([d - r * 0.35, d + r * 1.5, look.fog, look.outline], 40);
        // Occlusion radii follow the scene so big complexes still read as shapes.
        const broad = Math.min(16, Math.max(7, r * 0.22));
        g.set([2.6, broad, look.occlusion, 0.5 * this.height * camera.proj[5]], 44);
        g.set([...look.backgroundCenter, camera.shift[0]], 48);
        g.set([...look.backgroundEdge, camera.shift[1]], 52);
        g.set([...look.ink, 1], 56);
        g.set([...look.accent, 1], 60);
        const l = Math.hypot(-0.42, 0.62, 0.66);
        g.set([-0.42 / l, 0.62 / l, 0.66 / l, Math.max(1, Math.round(this.height / Math.max(1, (this.context.canvas as HTMLCanvasElement).clientHeight || this.height)))], 64);
        this.device.queue.writeBuffer(this.globals, 0, g);
    }

    render(camera: OrbitCamera): void {
        const t = this.targets;
        if (!t) return;
        camera.updateMatrices(this.width / this.height);
        this.writeGlobals(camera);
        const encoder = this.device.createCommandEncoder();

        const geometry = encoder.beginRenderPass({
            colorAttachments: [
                { view: t.albedo.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' },
                { view: t.normalDepth.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' },
            ],
            depthStencilAttachment: { view: t.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
        });
        geometry.setBindGroup(0, this.globalsGroup);
        if (this.meshIndexCount > 0) {
            geometry.setPipeline(this.meshPipeline);
            geometry.setVertexBuffer(0, this.meshPositions.buffer!);
            geometry.setVertexBuffer(1, this.meshNormals.buffer!);
            geometry.setVertexBuffer(2, this.meshColors.buffer!);
            geometry.setIndexBuffer(this.meshIndices.buffer!, 'uint32');
            geometry.drawIndexed(this.meshIndexCount);
        }
        if (this.cylinderCount > 0) {
            geometry.setPipeline(this.cylinderPipeline);
            geometry.setVertexBuffer(0, this.cylinderData.buffer!);
            geometry.setVertexBuffer(1, this.cylinderColors.buffer!);
            geometry.draw(CYLINDER_VERTICES, this.cylinderCount);
        }
        if (this.sphereCount > 0) {
            geometry.setPipeline(this.spherePipeline);
            geometry.setVertexBuffer(0, this.sphereData.buffer!);
            geometry.setVertexBuffer(1, this.sphereColors.buffer!);
            geometry.draw(4, this.sphereCount);
        }
        geometry.end();

        const fullscreen = (view: GPUTextureView, pipeline: GPURenderPipeline, groups: GPUBindGroup[]): void => {
            const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: { r: 1, g: 1, b: 1, a: 1 } }] });
            pass.setPipeline(pipeline);
            groups.forEach((group, i) => pass.setBindGroup(i, group));
            pass.draw(3);
            pass.end();
        };
        fullscreen(t.aoA.createView(), this.aoPipeline, [t.globalsDepthGroup]);
        fullscreen(t.aoB.createView(), this.blurPipeline, [t.globalsDepthGroup, t.blurGroups[0]]);
        fullscreen(t.aoA.createView(), this.blurPipeline, [t.globalsDepthGroup, t.blurGroups[1]]);
        fullscreen(t.lit.createView(), this.compositePipeline, [t.globalsDepthGroup, t.compositeGroup]);
        fullscreen(this.context.getCurrentTexture().createView(), this.fxaaPipeline, [t.fxaaGroup]);
        this.device.queue.submit([encoder.finish()]);
    }

    private destroyTargets(): void {
        if (!this.targets) return;
        const { albedo, normalDepth, depth, aoA, aoB, lit } = this.targets;
        for (const texture of [albedo, normalDepth, depth, aoA, aoB, lit]) texture.destroy();
        this.targets = null;
    }

    destroy(): void {
        this.destroyTargets();
        for (const slot of [this.sphereData, this.sphereColors, this.cylinderData, this.cylinderColors, this.meshPositions, this.meshNormals, this.meshColors, this.meshIndices]) slot.buffer?.destroy();
        this.globals.destroy();
        this.blurDirections.forEach(b => b.destroy());
    }
}
