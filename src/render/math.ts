/** Small column-major matrix, vector and quaternion helpers (just what the renderer needs). */
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // x, y, z, w
export type Mat4 = Float32Array;

export const v3 = {
    add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    scale: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a: Vec3): number => Math.hypot(a[0], a[1], a[2]),
    normalize: (a: Vec3): Vec3 => {
        const l = Math.hypot(a[0], a[1], a[2]) || 1;
        return [a[0] / l, a[1] / l, a[2] / l];
    },
    lerp: (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t],
};

export const quat = {
    identity: (): Quat => [0, 0, 0, 1],
    fromAxisAngle: (axis: Vec3, angle: number): Quat => {
        const [x, y, z] = v3.normalize(axis);
        const s = Math.sin(angle / 2);
        return [x * s, y * s, z * s, Math.cos(angle / 2)];
    },
    /** Hamilton product: applies b first, then a. */
    mul: (a: Quat, b: Quat): Quat => [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ],
    conjugate: (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]],
    normalize: (q: Quat): Quat => {
        const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
        return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
    },
    rotate: (q: Quat, v: Vec3): Vec3 => {
        const [x, y, z, w] = q;
        const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
        return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
    },
    slerp: (a: Quat, b: Quat, t: number): Quat => {
        let cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
        let bb = b;
        if (cos < 0) { cos = -cos; bb = [-b[0], -b[1], -b[2], -b[3]]; }
        if (cos > 0.9995) return quat.normalize([a[0] + (bb[0] - a[0]) * t, a[1] + (bb[1] - a[1]) * t, a[2] + (bb[2] - a[2]) * t, a[3] + (bb[3] - a[3]) * t]);
        const theta = Math.acos(cos), s = Math.sin(theta);
        const wa = Math.sin((1 - t) * theta) / s, wb = Math.sin(t * theta) / s;
        return [a[0] * wa + bb[0] * wb, a[1] * wa + bb[1] * wb, a[2] * wa + bb[2] * wb, a[3] * wa + bb[3] * wb];
    },
    /** Orientation whose -Z axis looks along `forward` with +Y close to `up`. */
    lookAlong: (forward: Vec3, up: Vec3 = [0, 1, 0]): Quat => {
        const f = v3.normalize(forward);
        let r = v3.cross(f, up);
        if (v3.len(r) < 1e-4) r = v3.cross(f, [1, 0, 0]);
        r = v3.normalize(r);
        const u = v3.cross(r, f);
        // Rotation matrix columns: right, up, -forward.
        const m00 = r[0], m10 = r[1], m20 = r[2], m01 = u[0], m11 = u[1], m21 = u[2], m02 = -f[0], m12 = -f[1], m22 = -f[2];
        const trace = m00 + m11 + m22;
        let q: Quat;
        if (trace > 0) {
            const s = 0.5 / Math.sqrt(trace + 1);
            q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
        } else if (m00 > m11 && m00 > m22) {
            const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
            q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
        } else if (m11 > m22) {
            const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
            q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
        } else {
            const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
            q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
        }
        return quat.normalize(q);
    },
};

export const mat4 = {
    /** Perspective projection with clip-space depth in [0, 1] (WebGPU convention). */
    perspective: (fovY: number, aspect: number, near: number, far: number, out: Mat4 = new Float32Array(16)): Mat4 => {
        const f = 1 / Math.tan(fovY / 2);
        out.fill(0);
        out[0] = f / aspect;
        out[5] = f;
        out[10] = far / (near - far);
        out[11] = -1;
        out[14] = (near * far) / (near - far);
        return out;
    },
    /** View matrix of a camera at `eye` with orientation `q` (camera looks down its -Z). */
    view: (eye: Vec3, q: Quat, out: Mat4 = new Float32Array(16)): Mat4 => {
        const [x, y, z, w] = q;
        // Rotation matrix of q, transposed (inverse rotation).
        const r00 = 1 - 2 * (y * y + z * z), r01 = 2 * (x * y - z * w), r02 = 2 * (x * z + y * w);
        const r10 = 2 * (x * y + z * w), r11 = 1 - 2 * (x * x + z * z), r12 = 2 * (y * z - x * w);
        const r20 = 2 * (x * z - y * w), r21 = 2 * (y * z + x * w), r22 = 1 - 2 * (x * x + y * y);
        out[0] = r00; out[1] = r01; out[2] = r02; out[3] = 0;
        out[4] = r10; out[5] = r11; out[6] = r12; out[7] = 0;
        out[8] = r20; out[9] = r21; out[10] = r22; out[11] = 0;
        out[12] = -(r00 * eye[0] + r10 * eye[1] + r20 * eye[2]);
        out[13] = -(r01 * eye[0] + r11 * eye[1] + r21 * eye[2]);
        out[14] = -(r02 * eye[0] + r12 * eye[1] + r22 * eye[2]);
        out[15] = 1;
        return out;
    },
    transformPoint: (m: Mat4, p: Vec3): Vec3 => [
        m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
        m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
        m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
    ],
};

export const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
