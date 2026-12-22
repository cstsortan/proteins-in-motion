import { app, type Provenance } from '../app/controller';
import { CHAIN_PALETTE, COLOR_SCHEMES, PLDDT_BANDS, type ColorScheme } from '../mol/colors';
import type { DrawStyle } from '../viewer/viewer';
import { useStore } from './store';

const STYLES: { id: DrawStyle; label: string; needsRibbon?: boolean }[] = [
    { id: 'cartoon', label: 'Ribbon', needsRibbon: true },
    { id: 'surface', label: 'Surface', needsRibbon: true },
    { id: 'ballAndStick', label: 'Ball and stick' },
    { id: 'spacefill', label: 'Spacefill' },
];

export const PROVENANCE_LABEL: Record<Provenance, string> = { still: 'Still', predicted: 'Predicted', replay: 'Replay', live: 'Live' };

const rgb = (c: number[]): string => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

export function Identity() {
    const subject = useStore(app.store, s => s.subject);
    const entry = useStore(app.store, s => s.entry);
    const style = useStore(app.store, s => s.style);
    const scheme = useStore(app.store, s => s.scheme);
    const hasRibbon = useStore(app.store, s => s.hasRibbon);
    const hasHydrogens = useStore(app.store, s => s.hasHydrogens);
    const hydrogens = useStore(app.store, s => s.hydrogens);
    const assemblies = useStore(app.store, s => s.assemblies);
    const assembly = useStore(app.store, s => s.assembly);
    const allRelated = useStore(app.store, s => s.related);
    const touring = useStore(app.store, s => s.tour !== null);
    const related = touring ? allRelated.filter(r => r.kind !== 'tour') : allRelated;
    const phase = useStore(app.store, s => s.phase);
    const hasFlexibility = useStore(app.store, s => s.replay !== null || s.subject?.provenance.kind === 'still');
    if (!subject || phase === 'loading') return <aside className="margin margin-left" />;

    const kind = subject.provenance.kind;
    const schemes = COLOR_SCHEMES.filter(c => (c.id !== 'confidence' || kind === 'predicted') && (c.id !== 'flexibility' || hasFlexibility));
    const organisms = [...new Set((entry?.polymers ?? []).map(p => p.organism).filter(Boolean))];

    return (
        <aside className="margin margin-left">
            <div className="margin-scroll identity">
                <div className="kicker">{subject.kicker}</div>
                <h1 className={subject.name.length > 34 ? 'long' : undefined}>{subject.name}</h1>
                {subject.blurb && <p className="blurb">{subject.blurb}</p>}
                <p className="provenance">
                    <span className={`mark mark-${kind}`}>{PROVENANCE_LABEL[kind]}</span>
                    {subject.provenance.text}
                </p>
                <dl className="facts">
                    <dt>Atoms</dt><dd>{subject.atomCount.toLocaleString()}</dd>
                    <dt>Residues</dt><dd>{subject.residueCount.toLocaleString()} in {subject.chainCount} {subject.chainCount === 1 ? 'chain' : 'chains'}</dd>
                    {organisms.length > 0 && <><dt>From</dt><dd>{organisms.slice(0, 2).join(', ')}</dd></>}
                    {entry?.released && kind === 'still' && <><dt>Released</dt><dd>{entry.released.slice(0, 4)}</dd></>}
                </dl>

                <div className="control">
                    <div className="control-label" id="style-label">Draw as</div>
                    <div className="segments cols-2" role="group" aria-labelledby="style-label">
                        {STYLES.map(s => (
                            <button key={s.id} aria-pressed={style === s.id} disabled={s.needsRibbon && !hasRibbon} onClick={() => void app.setStyle(s.id)}>{s.label}</button>
                        ))}
                    </div>
                </div>
                <div className="control">
                    <div className="control-label" id="colour-label">Colour by</div>
                    <div className="segments cols-3" role="group" aria-labelledby="colour-label">
                        {schemes.map(c => <button key={c.id} aria-pressed={scheme === c.id} title={c.hint} onClick={() => void app.setScheme(c.id)}>{c.id === 'flexibility' && kind === 'still' ? 'B-factor' : c.label}</button>)}
                    </div>
                    <Legend scheme={scheme} kind={kind} />
                </div>
                {hasHydrogens && (
                    <label className="check"><input type="checkbox" checked={hydrogens} onChange={event => void app.setHydrogens(event.target.checked)} />Show hydrogen atoms</label>
                )}
                {assemblies.length > 0 && (
                    <div className="control">
                        <div className="control-label" id="assembly-label">Show</div>
                        <div className="segments cols-2" role="group" aria-labelledby="assembly-label">
                            <button aria-pressed={assembly === null} onClick={() => app.setAssembly(null)} title="Exactly the atoms in the deposited file">As deposited</button>
                            <button aria-pressed={assembly !== null} onClick={() => app.setAssembly(assemblies[0])} title="The arrangement thought to exist in the cell">Biological assembly</button>
                        </div>
                    </div>
                )}
                <div className="control"><button className="button quiet" onClick={() => app.resetView()}>Reset the view</button></div>

                {related.length > 0 && (
                    <nav className="related" aria-label="More of this protein">
                        {related.map(link => (
                            <a key={link.href} href={link.href}>
                                <span className={`mark mark-${link.kind} related-label`}>{link.label}</span>
                                <span className="related-hint">{link.hint}</span>
                            </a>
                        ))}
                    </nav>
                )}
            </div>
            <Footer atoms={subject.atomCount} />
        </aside>
    );
}

/** Frame rate and renderer, measured, so "smooth" is a number rather than a claim. */
function Footer({ atoms }: { atoms: number }) {
    const fps = useStore(app.store, s => s.fps);
    const renderer = useStore(app.store, s => s.renderer);
    if (!renderer) return null;
    return <div className="margin-foot">{atoms.toLocaleString()} atoms at {fps} frames per second, drawn with {renderer === 'webgpu' ? 'WebGPU' : 'WebGL 2, the fallback renderer'}.</div>;
}

function Legend({ scheme, kind }: { scheme: ColorScheme; kind: Provenance }) {
    if (scheme === 'structure') return <div className="legend"><span><i style={{ background: '#de6e7f' }} />Helix</span><span><i style={{ background: '#e7b94c' }} />Strand</span><span><i style={{ background: '#aab6be' }} />Loop</span></div>;
    if (scheme === 'confidence') return <div className="legend">{PLDDT_BANDS.map(b => <span key={b.label}><i style={{ background: rgb(b.color) }} />{b.label}</span>)}</div>;
    if (scheme === 'rainbow') return <div className="legend"><span>Start of chain<i className="ramp" style={{ background: 'linear-gradient(90deg, #4a6fe3, #49b7d6, #6cc47b, #e3c84f, #e0624e)' }} />end</span></div>;
    if (scheme === 'flexibility') return <div className="legend"><span>{kind === 'still' ? 'Well ordered' : 'Steady'}<i className="ramp" style={{ background: 'linear-gradient(90deg, #2a4bd7, #eef0f2, #e0484d)' }} />{kind === 'still' ? 'smeared' : 'restless'}</span></div>;
    if (scheme === 'element') return <div className="legend"><span><i style={{ background: '#9a9fa6' }} />Carbon</span><span><i style={{ background: '#4f6fe0' }} />Nitrogen</span><span><i style={{ background: '#e5534b' }} />Oxygen</span><span><i style={{ background: '#e0b93a' }} />Sulfur</span><span><i style={{ background: '#3fa58c' }} />Ligand carbon</span></div>;
    return <div className="legend"><span>{CHAIN_PALETTE.slice(0, 6).map((c, i) => <i key={i} style={{ background: rgb(c), marginRight: 2 }} />)} One colour per chain</span></div>;
}
