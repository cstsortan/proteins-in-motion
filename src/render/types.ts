import type { OrbitCamera } from './camera';

/** Spheres drawn as ray-cast impostors. data: x, y, z, radius per sphere. colors: r, g, b, flag per sphere. */
export interface SphereBuffer {
    count: number;
    data: Float32Array;
    colors: Uint8Array;
}

/** Round sticks. data: ax, ay, az, radius, bx, by, bz, 0 per stick. colors: r, g, b, flag per stick. */
export interface CylinderBuffer {
    count: number;
    data: Float32Array;
    colors: Uint8Array;
}

/** Indexed triangles with per-vertex normal and colour (r, g, b, flag). */
export interface MeshBuffer {
    vertexCount: number;
    indexCount: number;
    positions: Float32Array;
    normals: Float32Array;
    colors: Uint8Array;
    indices: Uint32Array;
}

/**
 * The fourth colour byte is a flag, not opacity: 255 is ordinary matter, 0 marks
 * "emphasised" matter (a grabbed atom, a highlighted residue), which the WebGPU
 * renderer rims in the accent colour.
 */
export const FLAG_NORMAL = 255;
export const FLAG_EMPHASIS = 0;

export interface RenderLook {
    backgroundCenter: [number, number, number];
    backgroundEdge: [number, number, number];
    ink: [number, number, number];
    accent: [number, number, number];
    /** 0..1 strengths. */
    occlusion: number;
    outline: number;
    fog: number;
}

export interface Renderer {
    readonly kind: 'webgpu' | 'webgl2';
    look: RenderLook;
    setSpheres(buffer: SphereBuffer | null): void;
    setCylinders(buffer: CylinderBuffer | null): void;
    setMesh(buffer: MeshBuffer | null): void;
    /** Size of the drawing buffer in device pixels. */
    resize(width: number, height: number): void;
    render(camera: OrbitCamera): void;
    destroy(): void;
}

export const DEFAULT_LOOK: RenderLook = {
    backgroundCenter: [0.965, 0.975, 0.972],
    backgroundEdge: [0.842, 0.882, 0.89],
    ink: [0.07, 0.13, 0.17],
    accent: [0.165, 0.294, 0.843],
    occlusion: 1,
    outline: 0.55,
    fog: 0.6,
};
