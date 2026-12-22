// Sanity checks for the OpenMM WebAssembly engine, run in Node: `node tests/engine.check.mjs`.
//
// 1. Always: a small bead chain under the energy-conserving Verlet integrator must conserve energy,
//    and the scalar and the SIMD/threaded platforms must agree on it.
// 2. When `npm run data` has been run: for a real protein system, the WebAssembly build must give the
//    energy native OpenMM computed for the same coordinates, a thermostatted run must stay near its
//    target temperature without blowing up, and a pull tether must move the atom it is attached to.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { default: createOpenMM } = await import(`${root}public/engine/openmm.js`);
const M = await createOpenMM();
const fail = () => new Error(M.UTF8ToString(M._pm_last_error()));
const ok = code => { if (code < 0) throw fail(); return code; };

const f32 = values => { const p = M._malloc(values.length * 4); M.HEAPF32.set(values, p >> 2); return p; };
const i32 = values => { const p = M._malloc(values.length * 4); M.HEAP32.set(values, p >> 2); return p; };
const statePtr = M._malloc(8 * 5);
const state = () => {
    ok(M._pm_get_state(statePtr));
    const [potential, kinetic, timePs, temperature, pull] = M.HEAPF64.subarray(statePtr >> 3, (statePtr >> 3) + 5);
    return { potential, kinetic, timePs, temperature, pull };
};
const positions = n => {
    const p = M._malloc(n * 12);
    ok(M._pm_get_positions(p));
    const out = Float32Array.from(M.HEAPF32.subarray(p >> 2, (p >> 2) + n * 3));
    M._free(p);
    return out;
};
const VERLET = 1, LANGEVIN = 0, CPU = 0, REFERENCE = 1;
let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log(`  ok  ${name}`); };

console.log(`${M.UTF8ToString(M._pm_version())} (WebAssembly)`);

// ---- 1. energy conservation on a bead chain ----------------------------------------------------
{
    const n = 16;
    const xyz = [], masses = [], beads = [], bondIdx = [], bondParams = [], angleIdx = [], angleParams = [];
    for (let i = 0; i < n; i++) {
        xyz.push(i * 4.2, (i % 2) * 0.8, (i % 3) * 0.5); // bonds start stretched: rest length is 3.8 A
        masses.push(100);
        beads.push(4.0, 1.0);
        if (i > 0) { bondIdx.push(i - 1, i); bondParams.push(3.8, 20000); }
        if (i > 1) { angleIdx.push(i - 2, i - 1, i); angleParams.push(2.6, 40); }
    }
    const create = platform => ok(M._pm_create_cg(n, f32(xyz), f32(masses), n - 1, i32(bondIdx), f32(bondParams), n - 2, i32(angleIdx), f32(angleParams),
        0, 0, 0, f32(beads), 0, 0, 0, 0, VERLET, platform, 0, 0, 2, 2, 1));

    const totals = {};
    for (const [name, platform] of [['Reference', REFERENCE], ['CPU', CPU]]) {
        create(platform);
        const start = state();
        assert.ok(start.potential > 50, 'the stretched chain should start with stored energy');
        // Not exactly zero: OpenMM reports leapfrog kinetic energy at the half step.
        assert.ok(start.kinetic < 1, 'the chain should start at rest');
        const e0 = start.potential + start.kinetic;
        let worst = 0, peakKinetic = 0;
        for (let block = 0; block < 50; block++) {
            ok(M._pm_step(200)); // 50 x 200 x 2 fs = 20 ps
            const s = state();
            assert.ok(Number.isFinite(s.potential) && Number.isFinite(s.kinetic));
            worst = Math.max(worst, Math.abs(s.potential + s.kinetic - e0));
            peakKinetic = Math.max(peakKinetic, s.kinetic);
        }
        totals[name] = { e0, worst, peakKinetic };
        check(`${name}: Verlet conserves energy over 20 ps (drift ${worst.toExponential(1)} of ${e0.toFixed(1)} kJ/mol)`, () => {
            assert.ok(peakKinetic > 0.2 * e0, 'energy should actually flow into motion');
            assert.ok(worst < 0.01 * e0, `total energy drifted by ${worst} kJ/mol`);
        });
    }
    check('Reference and CPU platforms agree on the starting energy', () => {
        assert.ok(Math.abs(totals.Reference.e0 - totals.CPU.e0) < 1e-3 * totals.Reference.e0);
    });
}

// ---- 2. a real protein system --------------------------------------------------------------------
const systemPath = `${root}public/data/md/5awl.json`;
if (!existsSync(systemPath)) {
    console.log('  skipped: protein checks need the generated data (run `npm run data` first)');
} else {
    const system = JSON.parse(readFileSync(systemPath, 'utf8'));
    const raw = Buffer.from(system.positions, 'base64');
    const start = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    const n = system.numAtoms;
    const create = (integrator, platform, temperature, threads) => {
        const length = M.lengthBytesUTF8(system.systemXml) + 1, xml = M._malloc(length);
        M.stringToUTF8(system.systemXml, xml, length);
        const pos = f32(start);
        const created = M._pm_create_from_xml(xml, pos, integrator, platform, temperature, 2, system.stepFs, threads, 11);
        M._free(xml); M._free(pos);
        assert.equal(ok(created), n);
    };

    create(VERLET, REFERENCE, 0, 1);
    const reference = state().potential;
    check(`${system.name}: scalar platform matches native OpenMM (${(reference - system.referencePotentialKj).toExponential(1)} kJ/mol apart)`, () => {
        assert.ok(Math.abs(reference - system.referencePotentialKj) < 1e-6 * Math.abs(system.referencePotentialKj) + 1e-6);
    });
    create(VERLET, CPU, 0, 2);
    const fast = state().potential;
    check(`${system.name}: SIMD platform matches native OpenMM (${(fast - system.referencePotentialKj).toExponential(1)} kJ/mol apart)`, () => {
        assert.ok(Math.abs(fast - system.referencePotentialKj) < 0.05);
    });

    // The settings the app uses: Langevin thermostat at 300 K, the system's own time step.
    create(LANGEVIN, CPU, 300, 2);
    ok(M._pm_step(500)); // settle
    let sum = 0, samples = 0, lowest = Infinity, highest = -Infinity;
    for (let block = 0; block < 100; block++) {
        ok(M._pm_step(20));
        const s = state();
        assert.ok(Number.isFinite(s.potential) && Number.isFinite(s.temperature), 'the simulation blew up');
        sum += s.temperature; samples++;
        lowest = Math.min(lowest, s.potential); highest = Math.max(highest, s.potential);
    }
    const mean = sum / samples, simulated = state().timePs;
    check(`${system.name}: ${simulated.toFixed(0)} ps at 300 K stays stable (mean ${mean.toFixed(0)} K, energy between ${lowest.toFixed(0)} and ${highest.toFixed(0)} kJ/mol)`, () => {
        assert.ok(Math.abs(mean - 300) < 30, `mean temperature ${mean} K`);
        assert.ok(highest - lowest < 0.5 * Math.abs(fast) + 500, 'potential energy wandered implausibly');
    });

    // Pull one atom 12 A along x with the spring the app uses. The system removes centre-of-mass motion,
    // so the molecule cannot simply be dragged along: the atom moves only as far as the structure gives.
    const before = positions(n), atom = 0, spring = 600, reach = 12;
    ok(M._pm_set_pull(atom, spring, before[0] + reach, before[1], before[2]));
    ok(M._pm_step(1000));
    const during = positions(n), pulled = state(), moved = during[0] - before[0];
    check(`${system.name}: a pull tether stretches the structure (${moved.toFixed(1)} A along the pull, ${pulled.pull.toFixed(0)} kJ/mol in the spring)`, () => {
        assert.ok(moved > 0.8 && moved < reach, `the atom should follow the tether part of the way (moved ${moved} A)`);
        const slack = 0.5 * spring * (reach / 10) ** 2; // energy if the atom had not moved at all
        assert.ok(pulled.pull > 0 && pulled.pull < slack, `spring energy ${pulled.pull} of ${slack} kJ/mol`);
        assert.ok(Number.isFinite(pulled.potential));
    });
    ok(M._pm_set_pull(atom, 0, 0, 0, 0));
    ok(M._pm_step(50));
    check(`${system.name}: releasing the tether removes its energy`, () => assert.equal(state().pull, 0));
}

M._pm_destroy();
console.log(`${checks} engine checks passed`);
process.exit(0);
