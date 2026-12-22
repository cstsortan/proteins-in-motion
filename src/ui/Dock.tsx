import { useMemo } from 'react';
import { app, formatDuration, type LiveView, type ReplayView } from '../app/controller';
import { REPLAY_RATES } from '../motion/player';
import { useStore } from './store';

/** The transport bar: a timeline for replays, a control desk for live simulation. */
export function Dock() {
    const replay = useStore(app.store, s => s.replay);
    const live = useStore(app.store, s => s.live);
    const phase = useStore(app.store, s => s.phase);
    if (phase !== 'ready') return null;
    if (replay) return <ReplayDock replay={replay} />;
    if (live) return <LiveDock live={live} />;
    return null;
}

const PlayIcon = () => <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5v11l9-5.5z" fill="currentColor" /></svg>;
const PauseIcon = () => <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 2h3v10H3zM8 2h3v10H8z" fill="currentColor" /></svg>;

function ReplayDock({ replay }: { replay: ReplayView }) {
    const { meta, position, playing, rate, loadedFrames, refold } = replay;
    const last = meta.numFrames - 1;
    const total = last * meta.frameIntervalPs;
    // The drift trace: how far the backbone is from where it started, frame by frame.
    const trace = useMemo(() => {
        const max = Math.max(1, ...meta.rmsd);
        const step = Math.max(1, Math.floor(meta.rmsd.length / 400));
        let d = '';
        for (let i = 0; i < meta.rmsd.length; i += step) d += `${d ? 'L' : 'M'}${((i / last) * 100).toFixed(2)} ${(30 - (meta.rmsd[i] / max) * 24).toFixed(2)}`;
        return { d, max };
    }, [meta, last]);
    const frame = Math.min(last, Math.round(position));
    const x = (position / last) * 100;

    return (
        <section className="dock" aria-label="Simulation replay">
            <div className="dock-main">
                <button className="play" aria-label={playing ? 'Pause' : 'Play'} onClick={() => app.setPlaying(!playing)}>{playing ? <PauseIcon /> : <PlayIcon />}</button>
                <div className="timeline">
                    <input type="range" min={0} max={last} step={0.1} value={position} aria-label="Position in the simulation" aria-valuetext={formatDuration(position * meta.frameIntervalPs)} onChange={event => app.seek(parseFloat(event.target.value))} />
                    <svg viewBox="0 0 100 38" preserveAspectRatio="none" aria-hidden="true">
                        <rect x="0" y="33" width="100" height="2" fill="rgba(18,34,43,0.14)" />
                        <rect x="0" y="33" width={(loadedFrames / meta.numFrames) * 100} height="2" fill="rgba(18,34,43,0.3)" />
                        <path d={trace.d} fill="none" stroke="#a86400" strokeWidth="1.2" vectorEffect="non-scaling-stroke" opacity="0.85" />
                        <rect x="0" y="33" width={x} height="2" fill="#12222b" />
                        <line x1={x} x2={x} y1="2" y2="37" stroke="#12222b" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
                    </svg>
                </div>
                <div className="clock"><b>{formatDuration(position * meta.frameIntervalPs)}</b><span>of {formatDuration(total)} simulated</span></div>
                <label>
                    <span className="visually-hidden" style={{ position: 'absolute', clip: 'rect(0 0 0 0)' }}>Playback speed</span>
                    <select value={rate} onChange={event => app.setRate(Number(event.target.value))} aria-label="Playback speed">
                        {REPLAY_RATES.map(r => <option key={r} value={r}>{formatDuration(r * meta.frameIntervalPs)} per second</option>)}
                    </select>
                </label>
            </div>
            <div className="dock-foot">
                <span><span className="mark mark-replay">Replay</span></span>
                <span>Orange trace: drift from the starting structure, now {meta.rmsd[frame].toFixed(1)} Å (peak {trace.max.toFixed(1)} Å)</span>
                <span className="grow" />
                <label className="check" title="Work out helices and strands again for every frame. Useful when a protein unfolds.">
                    <input type="checkbox" checked={refold} onChange={event => void app.setRefold(event.target.checked)} />Recompute helices each frame
                </label>
                <span>{meta.source}, {meta.forceField}</span>
            </div>
        </section>
    );
}

function LiveDock({ live }: { live: LiveView }) {
    const { state, status } = live;
    const running = status === 'running';
    const psPerSecond = state ? (state.stepsPerSecond * live.stepFs) / 1000 : 0;
    // How long one microsecond (about what the fastest small proteins need to fold) would take at this rate.
    const secondsPerMicrosecond = psPerSecond > 0 ? 1e6 / psPerSecond : 0;

    if (status === 'failed') {
        return <section className="dock" role="alert"><p className="dock-message">The live simulation could not run. {live.message}</p></section>;
    }
    return (
        <section className="dock" aria-label="Live simulation">
            <div className="dock-main">
                <button className="play live" aria-label={running ? 'Pause the simulation' : 'Run the simulation'} disabled={status === 'starting'} onClick={() => app.setLiveRunning(!running)}>{running ? <PauseIcon /> : <PlayIcon />}</button>
                {status === 'starting' ? (
                    <div className="readouts"><div className="readout"><b>Starting OpenMM…</b><span>Loading the engine and building {live.numAtoms.toLocaleString()} atoms</span></div></div>
                ) : (
                    <div className="readouts">
                        <div className="readout"><b>{state ? formatDuration(state.timePs) : '0 ps'}</b><span>simulated so far</span></div>
                        <div className="readout"><b>{psPerSecond >= 10 ? psPerSecond.toFixed(0) : psPerSecond.toFixed(1)} ps</b><span>per second of your time</span></div>
                        <div className="readout"><b>{state ? state.temperature.toFixed(0) : '–'} K</b><span>temperature right now</span></div>
                        <div className="readout"><b>{state ? Math.round(state.potential).toLocaleString() : '–'}</b><span>potential energy, kJ/mol</span></div>
                    </div>
                )}
                <button className="button quiet" onClick={() => app.resetLive()}>Start over</button>
            </div>
            <div className="dock-foot">
                <span><span className="mark mark-live">Live</span></span>
                {live.message
                    ? <span className="dock-message">{live.message}</span>
                    : <span>{live.grabbing ? `Pulling ${live.grabbing} with a spring.` : 'Drag any atom to pull on it. Drag empty space to turn the view.'}</span>}
                <span className="grow" />
                <label className="slider">
                    Thermostat {live.temperature} K ({(live.temperature - 273.15).toFixed(0)} °C)
                    <input type="range" min={250} max={500} step={10} value={live.temperature} onChange={event => app.setTemperature(Number(event.target.value))} />
                </label>
            </div>
            <div className="dock-foot" style={{ borderTop: 0, paddingTop: 0, marginTop: 6 }}>
                <span>
                    {secondsPerMicrosecond > 0 && `At this speed, one microsecond of protein time (about what the fastest small proteins need to fold) would take ${humanTime(secondsPerMicrosecond)}. `}
                    {live.info ? `${live.info.version}, ${live.info.platform} platform, ${live.info.threads} ${live.info.threads === 1 ? 'thread' : 'threads'}.` : ''}
                    {live.energyCheck !== null && ` Starting energy agrees with native OpenMM to ${Math.abs(live.energyCheck) < 0.01 ? 'within 0.01' : Math.abs(live.energyCheck).toFixed(2)} kJ/mol.`}
                </span>
            </div>
        </section>
    );
}

function humanTime(seconds: number): string {
    if (seconds < 90) return `${Math.round(seconds)} seconds`;
    if (seconds < 5400) return `${Math.round(seconds / 60)} minutes`;
    if (seconds < 172800) return `${(seconds / 3600).toFixed(1)} hours`;
    if (seconds < 86400 * 60) return `${(seconds / 86400).toFixed(1)} days`;
    return `${(seconds / (86400 * 365.25)).toFixed(1)} years`;
}
