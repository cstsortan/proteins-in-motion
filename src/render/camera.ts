import { clamp, easeInOut, mat4, quat, v3, type Mat4, type Quat, type Vec3 } from './math';

/** Where the camera is: it orbits `target` at `distance`, oriented by `rotation`. */
export interface CameraPose {
    target: Vec3;
    rotation: Quat;
    distance: number;
}

export interface Ray {
    origin: Vec3;
    direction: Vec3;
}

const FOV_Y = (28 * Math.PI) / 180;

export class OrbitCamera {
    pose: CameraPose = { target: [0, 0, 0], rotation: quat.identity(), distance: 100 };
    /** Radius of the scene around the target, used for clip planes and fog. */
    sceneRadius = 50;
    readonly fovY = FOV_Y;
    aspect = 1;
    readonly view: Mat4 = new Float32Array(16);
    readonly proj: Mat4 = new Float32Array(16);
    near = 1;
    far = 1000;
    /** Moves the picture within the viewport, in normalized device units (+x is right), to leave room for panels. */
    shift: [number, number] = [0, 0];

    private tween: { from: CameraPose; to: CameraPose; start: number; duration: number } | null = null;
    /** Slow turntable rotation in radians per second (0 = off). */
    autoRotate = 0;

    get eye(): Vec3 {
        return v3.add(this.pose.target, quat.rotate(this.pose.rotation, [0, 0, this.pose.distance]));
    }

    /** Distance at which a sphere of `radius` fills `fill` of the smaller viewport dimension. */
    distanceToFit(radius: number, fill = 0.82): number {
        const half = Math.atan(Math.tan(this.fovY / 2) * Math.min(1, this.aspect));
        return radius / Math.sin(half) / fill;
    }

    frame(center: Vec3, radius: number, rotation?: Quat): CameraPose {
        return { target: [...center] as Vec3, rotation: rotation ?? this.pose.rotation, distance: this.distanceToFit(radius) };
    }

    setPose(pose: CameraPose): void {
        this.tween = null;
        this.pose = { target: [...pose.target] as Vec3, rotation: [...pose.rotation] as Quat, distance: pose.distance };
    }

    flyTo(pose: CameraPose, durationMs = 900): void {
        this.tween = { from: this.pose, to: pose, start: performance.now(), duration: durationMs };
    }

    get isAnimating(): boolean {
        return this.tween !== null || this.autoRotate !== 0;
    }

    /** Advance animations. Returns true if the pose changed. */
    tick(now: number, dtSeconds: number): boolean {
        let changed = false;
        if (this.tween) {
            const t = clamp((now - this.tween.start) / this.tween.duration, 0, 1);
            const k = easeInOut(t);
            const { from, to } = this.tween;
            this.pose = {
                target: v3.lerp(from.target, to.target, k),
                rotation: quat.slerp(from.rotation, to.rotation, k),
                distance: from.distance + (to.distance - from.distance) * k,
            };
            if (t >= 1) this.tween = null;
            changed = true;
        } else if (this.autoRotate !== 0) {
            this.pose.rotation = quat.normalize(quat.mul(quat.fromAxisAngle([0, 1, 0], this.autoRotate * dtSeconds), this.pose.rotation));
            changed = true;
        }
        return changed;
    }

    /** Drag to rotate: dx, dy in pixels, trackball style around the camera's own axes. */
    rotate(dx: number, dy: number): void {
        this.tween = null;
        const k = 0.006;
        const yaw = quat.fromAxisAngle([0, 1, 0], -dx * k);
        const pitch = quat.fromAxisAngle([1, 0, 0], -dy * k);
        this.pose.rotation = quat.normalize(quat.mul(this.pose.rotation, quat.mul(yaw, pitch)));
    }

    roll(angle: number): void {
        this.tween = null;
        this.pose.rotation = quat.normalize(quat.mul(this.pose.rotation, quat.fromAxisAngle([0, 0, 1], angle)));
    }

    /** Pan by a screen-space delta in pixels. */
    pan(dx: number, dy: number, viewportHeight: number): void {
        this.tween = null;
        const unitsPerPixel = (2 * this.pose.distance * Math.tan(this.fovY / 2)) / viewportHeight;
        const right = quat.rotate(this.pose.rotation, [1, 0, 0]);
        const up = quat.rotate(this.pose.rotation, [0, 1, 0]);
        this.pose.target = v3.add(this.pose.target, v3.add(v3.scale(right, -dx * unitsPerPixel), v3.scale(up, dy * unitsPerPixel)));
    }

    zoom(factor: number): void {
        this.tween = null;
        this.pose.distance = clamp(this.pose.distance * factor, 3, this.sceneRadius * 40 + 200);
    }

    updateMatrices(aspect: number): void {
        this.aspect = aspect;
        const d = this.pose.distance;
        // Clip planes hug the scene so depth precision goes where the molecule is.
        this.near = Math.max(0.5, d - this.sceneRadius * 2.2);
        this.far = d + this.sceneRadius * 2.2 + 10;
        mat4.view(this.eye, this.pose.rotation, this.view);
        mat4.perspective(this.fovY, aspect, this.near, this.far, this.proj);
        this.proj[8] = -this.shift[0];
        this.proj[9] = -this.shift[1];
    }

    /** Ray through a point of the viewport given in normalized device coordinates (-1..1, y up). */
    ray(ndcX: number, ndcY: number): Ray {
        const tan = Math.tan(this.fovY / 2);
        const dir = quat.rotate(this.pose.rotation, v3.normalize([(ndcX - this.shift[0]) * tan * this.aspect, (ndcY - this.shift[1]) * tan, -1]));
        return { origin: this.eye, direction: dir };
    }

    /** World-space size of one pixel at a given distance from the eye. */
    unitsPerPixel(depth: number, viewportHeight: number): number {
        return (2 * depth * Math.tan(this.fovY / 2)) / viewportHeight;
    }
}
