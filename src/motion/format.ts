/**
 * PMT1 trajectory chunks, as written by pipeline/trajformat.py:
 *
 *   gzip( "PMT1" | frames u32 | atoms u32 | quantum f32 | int16 deltas, byte-shuffled )
 *
 * The first frame is stored as is, each later frame as the difference from the one before.
 */
export interface Chunk {
    frames: number;
    atoms: number;
    /** frames x atoms x 3 positions in angstroms. */
    xyz: Float32Array;
}

/** Decode the bytes that remain after gunzip. */
export function decodeChunkBytes(data: Uint8Array): Chunk {
    if (data.length < 16 || String.fromCharCode(data[0], data[1], data[2], data[3]) !== 'PMT1') throw new Error('Not a PMT1 trajectory chunk.');
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const frames = view.getUint32(4, true), atoms = view.getUint32(8, true), quantum = view.getFloat32(12, true);
    const perFrame = atoms * 3, count = frames * perFrame;
    if (data.length !== 16 + count * 2) throw new Error('PMT1 chunk is truncated.');
    const low = data.subarray(16, 16 + count), high = data.subarray(16 + count);
    const xyz = new Float32Array(count);
    const running = new Int32Array(perFrame);
    for (let f = 0, k = 0; f < frames; f++) {
        for (let i = 0; i < perFrame; i++, k++) {
            // Reassemble a signed 16-bit delta from its two shuffled bytes.
            running[i] += ((low[k] | (high[k] << 8)) << 16) >> 16;
            xyz[k] = running[i] * quantum;
        }
    }
    return { frames, atoms, xyz };
}

export async function decodeChunk(gzipped: ArrayBuffer | Uint8Array): Promise<Chunk> {
    const stream = new Blob([gzipped as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    return decodeChunkBytes(new Uint8Array(await new Response(stream).arrayBuffer()));
}
