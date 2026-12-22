import { useState } from 'react';
import { app, formatDuration, type LigandView, type LiveView } from '../app/controller';
import type { TrajectoryMeta } from '../motion/player';
import { motmUrl, type EntryInfo, type Prediction, type Story } from '../data/sources';
import { PLDDT_BANDS } from '../mol/colors';
import { useStore } from './store';

/** The right-hand margin: the tour narration while a tour runs, otherwise the protein's story. */
export function Side() {
    const tour = useStore(app.store, s => s.tour);
    const phase = useStore(app.store, s => s.phase);
    return (
        <aside className="margin margin-right">
            <div className="margin-scroll">{tour ? <TourPanel /> : phase === 'ready' && <StoryPanel />}</div>
        </aside>
    );
}

function TourPanel() {
    const running = useStore(app.store, s => s.tour)!;
    const ligand = useStore(app.store, s => s.ligand);
    const { tour, step } = running;
    const current = tour.steps[Math.max(0, step)];
    const last = step >= tour.steps.length - 1;
    return (
        <section className="tour" aria-live="polite">
            <h2 className="tour-title">{tour.title}</h2>
            <div className="tour-progress" role="group" aria-label="Tour steps">
                {tour.steps.map((s, i) => (
                    <button key={i} className={i < step ? 'done' : undefined} aria-current={i === step ? 'step' : undefined} aria-label={`Step ${i + 1}: ${s.title}`} title={s.title} onClick={() => void app.showTourStep(i)} />
                ))}
            </div>
            <h3>{current.title}</h3>
            <p className="narration">{current.text}</p>
            <div className="row">
                <button className="button quiet" disabled={step <= 0} onClick={() => void app.showTourStep(step - 1)}>Back</button>
                {last
                    ? <button className="button" onClick={() => void app.endTour()}>Finish and explore</button>
                    : <button className="button" onClick={() => void app.showTourStep(step + 1)}>Next</button>}
                <span className="count">{step + 1} of {tour.steps.length}</span>
            </div>
            {ligand && <LigandCard ligand={ligand} />}
            <div className="sources">
                <div className="kicker">Sources for this tour</div>
                <ul className="story">
                    {tour.sources.map(s => <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.label}</a></li>)}
                </ul>
                {!last && <button className="more" onClick={() => void app.endTour()}>Leave the tour</button>}
            </div>
        </section>
    );
}

function StoryPanel() {
    const stories = useStore(app.store, s => s.stories);
    const entry = useStore(app.store, s => s.entry);
    const prediction = useStore(app.store, s => s.prediction);
    const subject = useStore(app.store, s => s.subject);
    const ligands = useStore(app.store, s => s.ligands);
    const ligand = useStore(app.store, s => s.ligand);
    const replay = useStore(app.store, s => s.replay?.meta ?? null);
    const live = useStore(app.store, s => s.live);
    const [tab, setTab] = useState(0);
    const story = stories[Math.min(tab, stories.length - 1)];
    const reading = subject?.featured?.reading;
    // One card per distinct molecule, not per copy.
    const distinct = ligands.map((l, i) => ({ l, i })).filter(({ l }, i) => ligands.findIndex(o => o.id === l.id) === i);

    return (
        <section className="story">
            {prediction && <Confidence prediction={prediction} />}
            {distinct.length > 0 && (
                <>
                    <h2>Small molecules bound here</h2>
                    <div className="ligand-list">
                        {distinct.map(({ l, i }) => (
                            <button key={l.id} className="chip" aria-pressed={ligand?.id === l.id} onClick={() => void (ligand?.id === l.id ? app.closeLigand() : app.showLigand(i))}>
                                {entry?.ligands.find(e => e.id === l.id)?.name ?? l.id}
                            </button>
                        ))}
                    </div>
                    {ligand && <LigandCard ligand={ligand} />}
                </>
            )}
            {stories.length > 1 && (
                <div className="segments tabs" role="tablist" style={{ marginTop: distinct.length || prediction ? 22 : 0 }}>
                    {stories.map((s, i) => <button key={s.accession} role="tab" aria-selected={i === tab} aria-pressed={i === tab} onClick={() => setTab(i)}>{shortName(s)}</button>)}
                </div>
            )}
            {live && <LiveNotes live={live} />}
            {replay && <ReplayNotes meta={replay} />}
            {story ? <StoryText story={story} /> : !live && !replay && <p className="empty-note" style={{ marginTop: distinct.length ? 22 : 0 }}>No UniProt record is linked to this structure, so there are no function or disease notes to show.</p>}

            <div className="credit">
                {story && <p>Function, location and disease notes from <a href={`https://www.uniprot.org/uniprotkb/${story.accession}/entry`} target="_blank" rel="noreferrer">UniProt {story.accession}</a> (CC BY 4.0), lightly trimmed.</p>}
                {entry && <EntryCredit entry={entry} />}
                {prediction && <p>Prediction from the <a href={`https://alphafold.ebi.ac.uk/entry/${prediction.accession}`} target="_blank" rel="noreferrer">AlphaFold Protein Structure Database</a>, model version {prediction.modelVersion} (CC BY 4.0).</p>}
                {replay && <p>Simulation: {replay.citation} Licence: {replay.license}. <a href={replay.url} target="_blank" rel="noreferrer">Source</a></p>}
                {reading && <p>Further reading: <a href={motmUrl(reading.motm)} target="_blank" rel="noreferrer">Molecule of the Month: {reading.title}</a>, RCSB PDB-101 (CC BY 4.0).</p>}
            </div>
        </section>
    );
}

/** What the live engine is doing, what to try, and what it cannot show. */
function LiveNotes({ live }: { live: LiveView }) {
    return (
        <>
            <h2>What is being computed</h2>
            <p>
                Each of the {live.numAtoms.toLocaleString()} atoms feels every other atom: springs along the bonds, electric attraction and repulsion, and a soft collision when two get too close.
                The engine adds up those forces, moves every atom forward by {live.stepFs} femtoseconds, and repeats.
            </p>
            <p>Hydrogens are simulated too; tick the box on the left to see them. Water is not simulated atom by atom: its average effect is approximated, which is what makes this fast enough to run here.</p>
            <h2>Things to try</h2>
            <ol>
                <li>Drag an atom at the end of a side chain and let go. It springs back almost at once.</li>
                <li>Pull one end of the chain away from the rest, then release it and watch what recovers and what does not.</li>
                <li>Raise the thermostat to 450 K. Everything shakes harder, and the loosest parts start to wander.</li>
            </ol>
            <h2>What this cannot show</h2>
            <p>Folding. Even the smallest protein here would need a day or more of computing at this speed to fold once, and most need far longer. For movement over long times, open one of the replays.</p>
        </>
    );
}

/** What a replay is a recording of. */
function ReplayNotes({ meta }: { meta: TrajectoryMeta }) {
    return (
        <>
            <h2>About this recording</h2>
            <p>
                Researchers simulated this protein in a box of water at {meta.temperatureK} K ({(meta.temperatureK - 273.15).toFixed(0)} °C) and saved its shape at regular intervals.
                You are seeing one frame every {formatDuration(meta.frameIntervalPs)}, blended smoothly, for {formatDuration((meta.numFrames - 1) * meta.frameIntervalPs)} in all.
            </p>
            <p>Water, ions and hydrogen atoms were part of the simulation but are left out here to keep the download small.</p>
        </>
    );
}

const shortName = (s: Story): string => (s.gene ?? s.name).slice(0, 18);

function StoryText({ story }: { story: Story }) {
    const [all, setAll] = useState(false);
    const functions = all ? story.functions : story.functions.slice(0, 1);
    return (
        <>
            <h2>What it does</h2>
            {functions.length ? functions.map((f, i) => <p key={i}>{all ? f : clip(f, 420)}</p>) : <p className="empty-note">UniProt has no function note for this protein.</p>}
            {(story.functions.length > 1 || (story.functions[0]?.length ?? 0) > 420) && <button className="more" onClick={() => setAll(!all)}>{all ? 'Show less' : 'Read the full note'}</button>}
            {story.locations.length > 0 && (
                <>
                    <h2>Where it is found</h2>
                    <ul className="places">{story.locations.slice(0, 6).map(l => <li key={l}>{l}</li>)}</ul>
                </>
            )}
            {story.diseases.length > 0 && (
                <>
                    <h2>In disease</h2>
                    {story.diseases.slice(0, 6).map(d => (
                        <details key={d.name}>
                            <summary>{d.name}</summary>
                            <p>{d.description}</p>
                        </details>
                    ))}
                    {story.diseases.length > 6 && <p className="credit">and {story.diseases.length - 6} more listed in UniProt.</p>}
                </>
            )}
            <h2>The protein</h2>
            <p style={{ fontSize: 15 }}>{story.name}{story.gene ? `, gene ${story.gene}` : ''}. {story.length.toLocaleString()} amino acids. {story.organism}.</p>
        </>
    );
}

/** Cut prose at a sentence end near the limit. */
function clip(text: string, limit: number): string {
    if (text.length <= limit) return text;
    const cut = text.lastIndexOf('. ', limit);
    return cut > limit * 0.4 ? text.slice(0, cut + 1) : `${text.slice(0, limit).replace(/\s+\S*$/, '')}…`;
}

function EntryCredit({ entry }: { entry: EntryInfo }) {
    const c = entry.citation;
    const authors = c ? (c.authors.length > 2 ? `${c.authors[0].replace(/,.*/, '')} and others` : c.authors.map(a => a.replace(/,.*/, '')).join(' and ')) : '';
    return (
        <p>
            Structure: <a href={`https://www.rcsb.org/structure/${entry.id}`} target="_blank" rel="noreferrer">PDB {entry.id}</a> (CC0)
            {c && <>, {authors}, {c.doi ? <a href={`https://doi.org/${c.doi}`} target="_blank" rel="noreferrer">{c.journal} {c.year}</a> : `${c.journal} ${c.year ?? ''}`}</>}.
        </p>
    );
}

function Confidence({ prediction }: { prediction: Prediction }) {
    return (
        <>
            <h2>How much to trust this prediction</h2>
            <div className="bands" role="img" aria-label="Share of residues in each confidence band">
                {prediction.bands.map((share, i) => <span key={i} style={{ width: `${share * 100}%`, background: `rgb(${PLDDT_BANDS[i].color.join(',')})` }} />)}
            </div>
            <p style={{ fontSize: 15 }}>
                {Math.round((prediction.bands[0] + prediction.bands[1]) * 100)}% of residues are predicted with high confidence. Blue regions are usually close to what experiments find.
                Yellow and orange regions are often flexible or disordered in the cell: their drawn shape is a placeholder, not a structure.
            </p>
        </>
    );
}

export function LigandCard({ ligand }: { ligand: LigandView }) {
    const c = ligand.chemistry;
    return (
        <div className="ligand-card">
            <h3>{ligand.name}</h3>
            <div className="sub">PDB ligand {ligand.id}{ligand.formula ? `, ${ligand.formula}` : ''}, chain {ligand.chain}</div>
            <div className="depiction">
                {c ? <span dangerouslySetInnerHTML={{ __html: c.svg }} /> : ligand.chemistryError ?? 'Drawing the molecule with RDKit…'}
            </div>
            {c && (
                <>
                    <dl className="props">
                        <dt>Weight</dt><dd>{c.weight.toFixed(1)} Da</dd>
                        <dt>logP</dt><dd>{c.logP.toFixed(2)}</dd>
                        <dt>H-bond donors</dt><dd>{c.donors}</dd>
                        <dt>Acceptors</dt><dd>{c.acceptors}</dd>
                        <dt>Polar surface</dt><dd>{c.polarSurface.toFixed(0)} Å²</dd>
                        <dt>Rotatable bonds</dt><dd>{c.rotatableBonds}</dd>
                    </dl>
                    <p className="note">
                        {c.ruleOfFiveViolations.length === 0 ? 'Within all four of Lipinski’s rule-of-five limits for drugs taken by mouth.' : `Outside Lipinski’s rule of five: ${c.ruleOfFiveViolations.join(', ')}.`}
                        {c.highlighted > 0 && ' Shaded atoms are the ones making polar contacts in this structure.'}
                    </p>
                </>
            )}
            <p className="contacts">
                Touches {ligand.pocketResidues.length} residues within 4 Å.
                {ligand.polar.length > 0 && <> Polar contacts (dashed, under 3.5 Å): {[...new Set(ligand.polar.map(p => p.label.replace(/ \S+$/, '')))].join(', ')}.</>}
            </p>
            <div className="row" style={{ marginTop: 10 }}>
                <button className="button quiet" onClick={() => app.toggleDock()}>{ligand.out ? 'Put it back in the pocket' : 'Slide it out of the pocket'}</button>
            </div>
            <p className="note">
                Sliding is an illustration: the molecule moves along a straight line so you can see the pocket it leaves. It is not a simulation of how the drug binds.
                {c && <> Drawing and properties computed here by RDKit {c.rdkitVersion}.</>}
            </p>
        </div>
    );
}
