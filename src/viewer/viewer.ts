/**
 * The stage: one canvas, one structure, one camera. Framework-free so the UI can drive
 * it imperatively (motion runs at display rate and must not go through React).
 */
import { OrbitCamera, type CameraPose } from '../render/camera';
import { quat, v3, type Quat, type Vec3 } from '../render/math';
import { FLAG_EMPHASIS, type CylinderBuffer, type MeshBuffer, type Renderer, type SphereBuffer } from '../render/types';
import { WebGLRenderer } from '../render/webgl';
import { WebGPURenderer } from '../render/webgpu';
import { colorAtoms, dimExcept, type ColorScheme } from '../mol/colors';
import { MolMesh, type MeshKind } from '../mol/geometry';
import { buildSpheres, buildSticks, visibleAtoms } from '../mol/scene';
import { clearestSide } from '../mol/select';
import { AtomFlag, readSecondaryStructure, recomputeSecondaryStructure, withCoordinates, type AtomTable, type LoadedStructure } from '../mol/structure';

export type DrawStyle = 'cartoon' | 'surface' | 'ballAndStick' | 'spacefill';

export interface ViewOptions {
    style: DrawStyle;
    scheme: ColorScheme;
    showHydrogens: boolean;
    /** Per-residue mobility for the flexibility colours (optional). */
    residueFlexibility: ArrayLike<number> | null;
    /** Atoms to keep in full colour while the rest fades (null = everything). */
    focus: Uint8Array | null;
    /** Atoms drawn as ball-and-stick on top of a ribbon or surface (e.g. a binding pocket). */
    detail: Uint8Array | null;
    /** Atoms rimmed in the accent colour. */
    emphasis: Uint8Array | null;
    /** Atom pairs joined by a dashed line (polar contacts). */
    contacts: Uint32Array | null;
    /** Work out helices and strands again for every moved frame, so a ribbon can melt. */
    refold: boolean;
}

export interface Hover {
    atom: number;
    x: number;
    y: number;
}

export interface GrabHandlers {
    /** Return false to refuse the grab (e.g. the simulation is not running). */
    start(atom: number, target: Vec3): boolean;
    move(target: Vec3): void;
    end(): void;
}

const DEFAULT_OPTIONS: ViewOptions = { style: 'cartoon', scheme: 'chain', showHydrogens: false, residueFlexibility: null, focus: null, detail: null, emphasis: null, contacts: null, refold: false };
const MAX_PIXEL_RATIO = 2;

export class Viewer {
    readonly camera = new OrbitCamera();
    renderer!: Renderer;
    options: ViewOptions = { ...DEFAULT_OPTIONS };
    loaded: LoadedStructure | null = null;
    /** Current coordinates (the reference ones until motion replaces them). */
    xyz: Float32Array = new Float32Array(0);

    onHover: (hover: Hover | null) => void = () => undefined;
    onFrame: (now: number, dtSeconds: number) => void = () => undefined;
    onBusy: (message: string | null) => void = () => undefined;
    onInteract: () => void = () => undefined;
    /** Called about once a second with the display frame rate. */
    onStats: (framesPerSecond: number) => void = () => undefined;
    grab: GrabHandlers | null = null;

    private rgb: Uint8Array = new Uint8Array(0);
    private atomVisible: Uint8Array = new Uint8Array(0);
    private pickable: Uint8Array = new Uint8Array(0);
    private mesh: MolMesh | null = null;
    private meshKind: MeshKind | null = null;
    private sphereBuffer: SphereBuffer | undefined;
    private stickBuffer: CylinderBuffer | undefined;
    private meshMoving = false;
    private meshPendingMove = false;
    private generation = 0;
    private dirty = true;
    private raf = 0;
    private lastTime = 0;
    private resizeObserver: ResizeObserver | null = null;
    private tether: { atom: number; target: Vec3 } | null = null;
    private disposed = false;
    private statFrames = 0;
    private statSince = performance.now();

    static async create(canvas: HTMLCanvasElement, prefer: 'webgpu' | 'webgl2' = 'webgpu'): Promise<Viewer> {
        const viewer = new Viewer(canvas);
        let renderer: Renderer | null = null;
        if (prefer === 'webgpu') {
            try {
                renderer = await WebGPURenderer.create(canvas);
            } catch (error) {
                console.warn('WebGPU is unavailable, using WebGL 2.', error);
            }
        }
        // A canvas that handed out a WebGPU context cannot give a WebGL one, and vice versa.
        renderer ??= WebGLRenderer.create(canvas);
        if (!renderer) throw new Error('This browser supports neither WebGPU nor WebGL 2, so the molecule cannot be drawn.');
        viewer.renderer = renderer;
        viewer.start();
        return viewer;
    }

    private constructor(readonly canvas: HTMLCanvasElement) {}

    private start(): void {
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(this.canvas);
        this.resize();
        this.bindInput();
        const loop = (now: number): void => {
            if (this.disposed) return;
            const dt = Math.min(0.1, (now - (this.lastTime || now)) / 1000);
            this.lastTime = now;
            this.statFrames++;
            if (now - this.statSince >= 1000) {
                this.onStats((this.statFrames * 1000) / (now - this.statSince));
                this.statFrames = 0;
                this.statSince = now;
            }
            this.onFrame(now, dt);
            if (this.camera.tick(now, dt)) this.dirty = true;
            if (this.dirty) {
                this.dirty = false;
                this.renderer.render(this.camera);
            }
            this.raf = requestAnimationFrame(loop);
        };
        this.raf = requestAnimationFrame(loop);
    }

    dispose(): void {
        this.disposed = true;
        cancelAnimationFrame(this.raf);
        this.resizeObserver?.disconnect();
        this.mesh?.dispose();
        this.renderer.destroy();
    }

    invalidate(): void {
        this.dirty = true;
    }

    private resize(): void {
        const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
        const width = Math.max(2, Math.round(this.canvas.clientWidth * ratio));
        const height = Math.max(2, Math.round(this.canvas.clientHeight * ratio));
        if (this.canvas.width !== width || this.canvas.height !== height) {
            this.canvas.width = width;
            this.canvas.height = height;
        }
        this.renderer.resize(width, height);
        this.camera.aspect = width / height;
        this.dirty = true;
    }

    // ---- structure and appearance -------------------------------------------------

    /** Show a structure. Resolves when the first picture of it is ready. */
    async show(loaded: LoadedStructure, options: Partial<ViewOptions> = {}, pose?: CameraPose): Promise<void> {
        const generation = ++this.generation;
        this.mesh?.dispose();
        this.mesh = null;
        this.meshKind = null;
        this.loaded = loaded;
        this.xyz = loaded.atoms.xyz.slice();
        this.moved = false;
        this.tether = null;
        this.options = { ...DEFAULT_OPTIONS, ...options };
        this.camera.sceneRadius = loaded.atoms.extent;
        this.camera.setPose(pose ?? this.defaultPose());
        await this.rebuild(generation);
    }

    defaultPose(): CameraPose {
        const atoms = this.loaded!.atoms;
        return this.camera.frame(atoms.center, atoms.extent, principalView(atoms));
    }

    async setOptions(patch: Partial<ViewOptions>): Promise<void> {
        if (!this.loaded) return;
        this.options = { ...this.options, ...patch };
        await this.rebuild(this.generation);
    }

    /** True when the structure has a backbone a ribbon can follow. */
    get hasRibbon(): boolean {
        const atoms = this.loaded?.atoms;
        if (!atoms) return false;
        for (let i = 0; i < atoms.count; i++) if (atoms.flags[i] & AtomFlag.Trace) return true;
        return false;
    }

    private get effectiveStyle(): DrawStyle {
        const { style } = this.options;
        return (style === 'cartoon' || style === 'surface') && !this.hasRibbon ? 'ballAndStick' : style;
    }

    private async rebuild(generation: number): Promise<void> {
        const loaded = this.loaded!;
        const { atoms } = loaded;
        const { scheme, focus, emphasis, detail, showHydrogens, residueFlexibility } = this.options;
        const style = this.effectiveStyle;
        const base = colorAtoms(atoms, scheme, { residueFlexibility });
        this.rgb = focus ? dimExcept(base, focus) : base;

        const wantsMesh: MeshKind | null = style === 'cartoon' ? 'cartoon' : style === 'surface' ? 'surface' : null;
        this.atomVisible = visibleAtoms(atoms, wantsMesh ? 'ligands' : 'all', showHydrogens);
        if (wantsMesh && detail) for (let i = 0; i < atoms.count; i++) if (detail[i] && !(atoms.flags[i] & AtomFlag.Hydrogen)) this.atomVisible[i] = 1;

        // What the pointer can hit: drawn atoms, plus backbone trace atoms under a ribbon or surface.
        this.pickable = this.atomVisible.slice();
        if (wantsMesh) for (let i = 0; i < atoms.count; i++) if (atoms.flags[i] & AtomFlag.Trace) this.pickable[i] = 1;

        this.uploadAtoms();

        if (wantsMesh) {
            if (this.meshKind !== wantsMesh) {
                this.mesh?.dispose();
                this.mesh = new MolMesh(loaded, wantsMesh);
                this.meshKind = wantsMesh;
                if (wantsMesh === 'surface') this.onBusy('Computing the molecular surface…');
            }
            try {
                let moved = loaded.structure;
                if (this.isMoved) {
                    moved = withCoordinates(loaded, this.xyz, !this.options.refold);
                    if (this.options.refold) await recomputeSecondaryStructure(moved);
                }
                const buffer = await this.mesh!.update(this.rgb, emphasis, moved);
                if (generation !== this.generation) return;
                this.renderer.setMesh(buffer);
            } finally {
                this.onBusy(null);
            }
        } else {
            this.mesh?.dispose();
            this.mesh = null;
            this.meshKind = null;
            this.renderer.setMesh(null);
        }
        this.dirty = true;
    }

    private get isMoved(): boolean {
        return this.moved && this.loaded !== null && this.loaded.isPlainModel;
    }
    private moved = false;

    private uploadAtoms(): void {
        const atoms = this.loaded!.atoms;
        const style = this.effectiveStyle;
        const selection = { visible: this.atomVisible, emphasis: this.options.emphasis };
        let spheres = buildSpheres(atoms, this.xyz, this.rgb, style === 'spacefill' ? 'spacefill' : 'ballAndStick', selection, this.sphereBuffer);
        this.sphereBuffer = spheres;
        let sticks: CylinderBuffer | null = null;
        if (style !== 'spacefill') {
            sticks = buildSticks(atoms, this.xyz, this.rgb, selection, this.stickBuffer);
            this.stickBuffer = sticks;
        }
        if (this.options.contacts?.length) sticks = this.withContacts(sticks, this.options.contacts);
        if (this.tether) ({ spheres, sticks } = this.withTether(spheres, sticks));
        this.renderer.setSpheres(spheres);
        this.renderer.setCylinders(sticks);
    }

    /** Dashed lines between pairs of atoms, in ink. */
    private withContacts(sticks: CylinderBuffer | null, pairs: Uint32Array): CylinderBuffer {
        const DASHES = 4;
        const n = sticks?.count ?? 0, extra = (pairs.length / 2) * DASHES;
        const data = new Float32Array((n + extra) * 8), colors = new Uint8Array((n + extra) * 4);
        if (sticks) {
            data.set(sticks.data.subarray(0, n * 8));
            colors.set(sticks.colors.subarray(0, n * 4));
        }
        const [r, g, b] = this.renderer.look.ink.map(c => Math.round(c * 255));
        const { xyz } = this;
        let k = n;
        for (let p = 0; p < pairs.length; p += 2) {
            const a = pairs[p] * 3, c = pairs[p + 1] * 3;
            for (let d = 0; d < DASHES; d++, k++) {
                // Each dash covers the first 55% of its slot, leaving a gap before the next.
                const t0 = (d + 0.225) / DASHES, t1 = (d + 0.775) / DASHES;
                for (let axis = 0; axis < 3; axis++) {
                    data[k * 8 + axis] = xyz[a + axis] + (xyz[c + axis] - xyz[a + axis]) * t0;
                    data[k * 8 + 4 + axis] = xyz[a + axis] + (xyz[c + axis] - xyz[a + axis]) * t1;
                }
                data[k * 8 + 3] = 0.075;
                colors.set([r, g, b, 255], k * 4);
            }
        }
        return { count: n + extra, data, colors };
    }

    /** The line between a grabbed atom and the pointer, drawn in the accent colour. */
    private withTether(spheres: SphereBuffer, sticks: CylinderBuffer | null): { spheres: SphereBuffer; sticks: CylinderBuffer } {
        const { atom, target } = this.tether!;
        const [r, g, b] = this.renderer.look.accent.map(c => Math.round(c * 255));
        const sData = new Float32Array((spheres.count + 2) * 4), sColors = new Uint8Array((spheres.count + 2) * 4);
        sData.set(spheres.data.subarray(0, spheres.count * 4));
        sColors.set(spheres.colors.subarray(0, spheres.count * 4));
        const a: Vec3 = [this.xyz[atom * 3], this.xyz[atom * 3 + 1], this.xyz[atom * 3 + 2]];
        sData.set([...a, 0.75, ...target, 0.45], spheres.count * 4);
        sColors.set([r, g, b, FLAG_EMPHASIS, r, g, b, FLAG_EMPHASIS], spheres.count * 4);
        const n = sticks?.count ?? 0;
        const cData = new Float32Array((n + 1) * 8), cColors = new Uint8Array((n + 1) * 4);
        if (sticks) {
            cData.set(sticks.data.subarray(0, n * 8));
            cColors.set(sticks.colors.subarray(0, n * 4));
        }
        cData.set([...a, 0.09, ...target, 0], n * 8);
        cColors.set([r, g, b, FLAG_EMPHASIS], n * 4);
        return { spheres: { count: spheres.count + 2, data: sData, colors: sColors }, sticks: { count: n + 1, data: cData, colors: cColors } };
    }

    // ---- motion -------------------------------------------------------------------

    /** Replace the coordinates (replay frame or live simulation step). Cheap; call every frame. */
    setCoordinates(xyz: Float32Array, moveRibbon = true): void {
        if (!this.loaded || xyz.length !== this.xyz.length) return;
        this.xyz = xyz;
        this.moved = true;
        this.uploadAtoms();
        this.dirty = true;
        if (moveRibbon && this.mesh && this.meshKind === 'cartoon') this.moveMesh();
    }

    /** Back to the reference coordinates of the loaded structure. */
    resetCoordinates(): void {
        if (!this.loaded) return;
        this.setCoordinates(this.loaded.atoms.xyz.slice());
    }

    /** Ribbon geometry follows asynchronously; if frames arrive faster than it rebuilds, the latest wins. */
    private moveMesh(): void {
        if (this.meshMoving) {
            this.meshPendingMove = true;
            return;
        }
        const loaded = this.loaded!, mesh = this.mesh!, generation = this.generation;
        if (!loaded.isPlainModel) return;
        this.meshMoving = true;
        const moved = withCoordinates(loaded, this.xyz, !this.options.refold);
        const ready = this.options.refold ? recomputeSecondaryStructure(moved).then(() => this.adoptFold(readSecondaryStructure(loaded, moved))) : Promise.resolve();
        ready.then(() => mesh.update(this.rgb, this.options.emphasis, moved))
            .then((buffer: MeshBuffer) => {
                if (generation === this.generation && this.mesh === mesh) {
                    this.renderer.setMesh(buffer);
                    this.dirty = true;
                }
            })
            .catch(error => console.error('Ribbon update failed', error))
            .finally(() => {
                this.meshMoving = false;
                if (this.meshPendingMove && generation === this.generation && this.mesh === mesh) {
                    this.meshPendingMove = false;
                    this.moveMesh();
                }
            });
    }

    /** Take a freshly computed helix/strand assignment as the current one, and recolour if colours depend on it. */
    private adoptFold(residueSS: Uint8Array): void {
        const { atoms } = this.loaded!;
        atoms.residueSS.set(residueSS);
        if (this.options.scheme !== 'structure') return;
        const base = colorAtoms(atoms, 'structure');
        this.rgb = this.options.focus ? dimExcept(base, this.options.focus) : base;
        this.uploadAtoms();
    }

    setTether(atom: number, target: Vec3 | null): void {
        this.tether = target ? { atom, target } : null;
        if (this.loaded) this.uploadAtoms();
        this.dirty = true;
    }

    // ---- camera helpers -----------------------------------------------------------

    /** Centre and radius of a set of atoms at their current positions. */
    boundsOf(mask: Uint8Array): { center: Vec3; radius: number } | null {
        let cx = 0, cy = 0, cz = 0, n = 0;
        const { xyz } = this;
        for (let i = 0; i < mask.length; i++) if (mask[i]) { cx += xyz[i * 3]; cy += xyz[i * 3 + 1]; cz += xyz[i * 3 + 2]; n++; }
        if (n === 0) return null;
        cx /= n; cy /= n; cz /= n;
        let r2 = 0;
        for (let i = 0; i < mask.length; i++) if (mask[i]) {
            const dx = xyz[i * 3] - cx, dy = xyz[i * 3 + 1] - cy, dz = xyz[i * 3 + 2] - cz;
            r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
        }
        return { center: [cx, cy, cz], radius: Math.sqrt(r2) + 2 };
    }

    /**
     * A pose that looks at a set of atoms from outside the molecule, so the view is not
     * blocked by the rest of the protein.
     */
    poseFor(mask: Uint8Array, padding = 1.6, from?: Vec3): CameraPose | null {
        const bounds = this.boundsOf(mask);
        if (!bounds || !this.loaded) return null;
        // `from` is the side to look from (e.g. the open mouth of a pocket). Otherwise: for a small part of
        // the molecule, whichever side hides it least; for most of the molecule, straight out from the centre.
        let outward = from ?? v3.sub(bounds.center, this.loaded.atoms.center);
        let chosen = 0;
        for (let i = 0; i < mask.length; i++) chosen += mask[i];
        if (!from && chosen < mask.length * 0.35) outward = clearestSide(this.xyz, mask, bounds.center, bounds.radius, v3.len(outward) > 0.5 ? outward : [0, 0, 1]);
        const rotation: Quat = v3.len(outward) > 0.5 ? quat.lookAlong(v3.scale(outward, -1), quat.rotate(this.camera.pose.rotation, [0, 1, 0])) : this.camera.pose.rotation;
        return { target: bounds.center, rotation, distance: this.camera.distanceToFit(Math.max(6, bounds.radius) * padding) };
    }

    // ---- pointer ------------------------------------------------------------------

    private ndc(event: { clientX: number; clientY: number }): [number, number] {
        const rect = this.canvas.getBoundingClientRect();
        return [((event.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((event.clientY - rect.top) / rect.height) * 2];
    }

    /** Index of the front-most atom under a client position, or -1. */
    pick(event: { clientX: number; clientY: number }): number {
        const atoms = this.loaded?.atoms;
        if (!atoms) return -1;
        const [x, y] = this.ndc(event);
        const { origin, direction } = this.camera.ray(x, y);
        const style = this.effectiveStyle;
        const { xyz, pickable, atomVisible } = this;
        let best = -1, bestT = Infinity;
        for (let i = 0; i < atoms.count; i++) {
            if (!pickable[i]) continue;
            const r = atomVisible[i] ? (style === 'spacefill' ? atoms.radius[i] : 0.7) : 1.9;
            const ox = origin[0] - xyz[i * 3], oy = origin[1] - xyz[i * 3 + 1], oz = origin[2] - xyz[i * 3 + 2];
            const b = ox * direction[0] + oy * direction[1] + oz * direction[2];
            const h = b * b - (ox * ox + oy * oy + oz * oz - r * r);
            if (h < 0) continue;
            const t = -b - Math.sqrt(h);
            if (t > 0 && t < bestT) { bestT = t; best = i; }
        }
        return best;
    }

    /** Where the pointer ray meets the plane through `through` that faces the camera. */
    private pointOnViewPlane(event: PointerEvent, through: Vec3): Vec3 {
        const [x, y] = this.ndc(event);
        const { origin, direction } = this.camera.ray(x, y);
        const normal = quat.rotate(this.camera.pose.rotation, [0, 0, 1]);
        const t = v3.dot(v3.sub(through, origin), normal) / v3.dot(direction, normal);
        return v3.add(origin, v3.scale(direction, t));
    }

    private bindInput(): void {
        const { canvas } = this;
        const pointers = new Map<number, { x: number; y: number }>();
        let mode: 'none' | 'rotate' | 'pan' | 'grab' | 'pinch' = 'none';
        let pinchDistance = 0;
        let grabAnchor: Vec3 = [0, 0, 0];

        canvas.addEventListener('pointerdown', event => {
            try { canvas.setPointerCapture(event.pointerId); } catch { /* not a live pointer (scripted event) */ }
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            this.onInteract();
            if (pointers.size === 2) {
                const [a, b] = [...pointers.values()];
                pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
                mode = 'pinch';
                return;
            }
            if (this.grab && event.button === 0 && !event.shiftKey) {
                const atom = this.pick(event);
                if (atom >= 0) {
                    grabAnchor = [this.xyz[atom * 3], this.xyz[atom * 3 + 1], this.xyz[atom * 3 + 2]];
                    if (this.grab.start(atom, grabAnchor)) {
                        mode = 'grab';
                        this.setTether(atom, grabAnchor);
                        return;
                    }
                }
            }
            mode = event.button === 2 || event.button === 1 || event.shiftKey ? 'pan' : 'rotate';
        });

        canvas.addEventListener('pointermove', event => {
            const last = pointers.get(event.pointerId);
            if (!last) {
                const atom = this.pick(event);
                this.onHover(atom >= 0 ? { atom, x: event.clientX, y: event.clientY } : null);
                canvas.style.cursor = atom >= 0 && this.grab ? 'grab' : '';
                return;
            }
            const dx = event.clientX - last.x, dy = event.clientY - last.y;
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (mode === 'pinch' && pointers.size === 2) {
                const [a, b] = [...pointers.values()];
                const distance = Math.hypot(a.x - b.x, a.y - b.y);
                if (pinchDistance > 0) this.camera.zoom(pinchDistance / distance);
                pinchDistance = distance;
            } else if (mode === 'grab' && this.grab && this.tether) {
                const target = this.pointOnViewPlane(event, grabAnchor);
                this.grab.move(target);
                this.setTether(this.tether.atom, target);
            } else if (mode === 'rotate') {
                this.camera.rotate(dx, dy);
            } else if (mode === 'pan') {
                this.camera.pan(dx, dy, canvas.clientHeight);
            }
            this.dirty = true;
        });

        const release = (event: PointerEvent): void => {
            pointers.delete(event.pointerId);
            if (mode === 'grab') {
                this.grab?.end();
                this.setTether(0, null);
            }
            if (pointers.size === 0) mode = 'none';
        };
        canvas.addEventListener('pointerup', release);
        canvas.addEventListener('pointercancel', release);
        canvas.addEventListener('pointerleave', () => this.onHover(null));
        canvas.addEventListener('contextmenu', event => event.preventDefault());
        canvas.addEventListener('wheel', event => {
            event.preventDefault();
            this.onInteract();
            if (event.ctrlKey) this.camera.zoom(Math.exp(event.deltaY * 0.01)); // trackpad pinch
            else this.camera.zoom(Math.exp(event.deltaY * 0.0015));
            this.dirty = true;
        }, { passive: false });
    }
}

/**
 * A flattering default view: look down the axis along which the molecule is thinnest,
 * with its longest axis running across the screen.
 */
function principalView(atoms: AtomTable): Quat {
    // Covariance of the trace atoms (or of every atom if there is no backbone).
    let n = 0;
    const c = atoms.center;
    const m = [0, 0, 0, 0, 0, 0]; // xx, xy, xz, yy, yz, zz
    const step = Math.max(1, Math.floor(atoms.count / 20000));
    for (let i = 0; i < atoms.count; i += step) {
        if (atoms.flags[i] & AtomFlag.Water) continue;
        const x = atoms.xyz[i * 3] - c[0], y = atoms.xyz[i * 3 + 1] - c[1], z = atoms.xyz[i * 3 + 2] - c[2];
        m[0] += x * x; m[1] += x * y; m[2] += x * z; m[3] += y * y; m[4] += y * z; m[5] += z * z;
        n++;
    }
    if (n < 3) return quat.identity();
    const mul = (v: Vec3): Vec3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[1] * v[0] + m[3] * v[1] + m[4] * v[2], m[2] * v[0] + m[4] * v[1] + m[5] * v[2]];
    // Power iteration for the longest axis, then again in the plane orthogonal to it.
    let long: Vec3 = [1, 0.3, 0.2];
    for (let i = 0; i < 40; i++) long = v3.normalize(mul(long));
    let mid: Vec3 = v3.cross(long, [0.2, 1, 0.3]);
    for (let i = 0; i < 40; i++) {
        mid = mul(mid);
        mid = v3.normalize(v3.sub(mid, v3.scale(long, v3.dot(mid, long))));
    }
    const thin = v3.cross(long, mid);
    // Wide molecules sit horizontally; a slight tilt keeps the view from feeling flat.
    const base = quat.lookAlong(v3.scale(thin, -1), mid);
    return quat.normalize(quat.mul(base, quat.fromAxisAngle([1, 0.4, 0], -0.22)));
}
