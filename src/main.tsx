// Temporary harness: render one structure to check the pipeline end to end.
import { loadStructure } from './mol/structure';
import { Viewer, type DrawStyle } from './viewer/viewer';

const params = new URLSearchParams(location.search);
const canvas = document.createElement('canvas');
canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;display:block';
document.body.style.margin = '0';
document.body.append(canvas);

const viewer = await Viewer.create(canvas, params.get('renderer') === 'webgl' ? 'webgl2' : 'webgpu');
const id = params.get('id') ?? '4hhb';
const data = new Uint8Array(await (await fetch(`https://models.rcsb.org/${id}.bcif`)).arrayBuffer());
const t0 = performance.now();
const loaded = await loadStructure(data, 'bcif', { assembly: params.get('assembly') ?? undefined });
await viewer.show(loaded, { style: (params.get('style') as DrawStyle) ?? 'cartoon', scheme: (params.get('scheme') as any) ?? 'chain' });
console.log(`ready ${viewer.renderer.kind} atoms=${loaded.atoms.count} in ${(performance.now() - t0).toFixed(0)}ms`);
(window as any).viewer = viewer;
document.title = `ready ${viewer.renderer.kind}`;
