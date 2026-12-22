import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeChunk, decodeChunkBytes } from '../src/motion/format';

// Written by pipeline/test_pipeline.py --write-fixture, so the Python writer and this reader meet on the same bytes.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

describe('PMT1 trajectory chunks', () => {
    it('decodes what the Python pipeline wrote', async () => {
        const expected = JSON.parse(fixture('chunk.json').toString());
        const chunk = await decodeChunk(new Uint8Array(fixture('chunk.pmt')));
        expect(chunk.frames).toBe(expected.frames);
        expect(chunk.atoms).toBe(expected.atoms);
        expect(chunk.xyz.length).toBe(expected.xyz.length);
        let worst = 0;
        for (let i = 0; i < expected.xyz.length; i++) worst = Math.max(worst, Math.abs(chunk.xyz[i] - expected.xyz[i]));
        expect(worst).toBeLessThanOrEqual(expected.quantum / 2 + 1e-4);
    });

    it('rebuilds negative and accumulated steps', () => {
        // One atom, three frames, x = 1.00, 0.97, -2.50 at a 0.01 quantum: deltas 100, -3, -347.
        const deltas = [100, 0, 0, -3, 0, 0, -347, 0, 0];
        const bytes = new Uint8Array(16 + deltas.length * 2);
        bytes.set([0x50, 0x4d, 0x54, 0x31]);
        const view = new DataView(bytes.buffer);
        view.setUint32(4, 3, true);
        view.setUint32(8, 1, true);
        view.setFloat32(12, 0.01, true);
        deltas.forEach((d, i) => {
            bytes[16 + i] = d & 0xff;
            bytes[16 + deltas.length + i] = (d >> 8) & 0xff;
        });
        const { xyz } = decodeChunkBytes(bytes);
        expect(xyz[0]).toBeCloseTo(1.0, 5);
        expect(xyz[3]).toBeCloseTo(0.97, 5);
        expect(xyz[6]).toBeCloseTo(-2.5, 5);
    });

    it('refuses other files and truncated chunks', () => {
        expect(() => decodeChunkBytes(new Uint8Array(32))).toThrow(/PMT1/);
        const short = new Uint8Array(20);
        short.set([0x50, 0x4d, 0x54, 0x31]);
        new DataView(short.buffer).setUint32(4, 2, true);
        new DataView(short.buffer).setUint32(8, 2, true);
        expect(() => decodeChunkBytes(short)).toThrow(/truncated/);
    });
});
