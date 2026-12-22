import { useEffect, useRef, useState } from 'react';
import { app } from '../app/controller';
import { About } from './About';
import { Dock } from './Dock';
import { Home } from './Home';
import { Identity } from './Identity';
import { Search } from './Search';
import { Side } from './Side';
import { useStore } from './store';

export function App() {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [fatal, setFatal] = useState<string | null>(null);
    const page = useStore(app.store, s => s.page);
    const phase = useStore(app.store, s => s.phase);
    const touring = useStore(app.store, s => s.tour !== null);

    useEffect(() => {
        app.attach(canvas.current!).catch(error => setFatal((error as Error).message));
    }, []);

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLButtonElement) return;
            const state = app.store.get();
            if (event.key === ' ' && state.replay) { event.preventDefault(); app.setPlaying(!state.replay.playing); }
            else if (event.key === ' ' && state.live) { event.preventDefault(); app.setLiveRunning(state.live.status !== 'running'); }
            else if (state.tour && event.key === 'ArrowRight') void app.showTourStep(state.tour.step + 1);
            else if (state.tour && event.key === 'ArrowLeft') void app.showTourStep(state.tour.step - 1);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    return (
        <div className="app" data-page={page} data-tour={touring || undefined}>
            <canvas ref={canvas} className="stage" aria-label="Three-dimensional view of the molecule. Drag to rotate, scroll to zoom, shift-drag to pan." />
            {page === 'home' ? <Home /> : phase !== 'error' && <><Identity /><Side /><Dock /></>}
            <header className="bar">
                <a className="wordmark" href="#/">Proteins <em>in motion</em></a>
                {page === 'view' && <Search />}
                <span className="bar-spacer" />
                <button className="text-button" onClick={() => app.store.set({ about: true })}>Data, licences and limits</button>
            </header>
            <Overlays fatal={fatal} />
            <About />
        </div>
    );
}

/** Beside the pointer, on the side that has more room, so the label never leaves the screen. */
function beside({ x, y }: { x: number; y: number }): React.CSSProperties {
    const { clientWidth, clientHeight } = document.documentElement;
    return {
        ...(x > clientWidth / 2 ? { right: clientWidth - x + 14 } : { left: x + 14 }),
        ...(y > clientHeight - 64 ? { bottom: clientHeight - y + 14 } : { top: y + 14 }),
    };
}

function Overlays({ fatal }: { fatal: string | null }) {
    const phase = useStore(app.store, s => s.phase);
    const label = useStore(app.store, s => s.loadingLabel);
    const error = useStore(app.store, s => s.error);
    const busy = useStore(app.store, s => s.busy);
    const hover = useStore(app.store, s => s.hover);
    const fps = useStore(app.store, s => s.fps);
    const renderer = useStore(app.store, s => s.renderer);
    const atoms = useStore(app.store, s => s.subject?.atomCount ?? 0);
    const page = useStore(app.store, s => s.page);

    if (fatal) return <div className="status" role="alert"><p>{fatal}</p></div>;
    return (
        <>
            {phase === 'loading' && page === 'view' && <div className="status" role="status"><p>{label}</p><div className="loader" /></div>}
            {phase === 'error' && (
                <div className="status" role="alert">
                    <p>{error}</p>
                    <div className="row"><a className="button" href="#/">Back to the start</a><button className="button quiet" onClick={() => void app.route()}>Try again</button></div>
                </div>
            )}
            {busy && <div className="busy" role="status">{busy}</div>}
            {hover && <div className="hover-label" style={beside(hover)}>{hover.label}</div>}
            {renderer && phase === 'ready' && page === 'home' && (
                <div className="hud">
                    {atoms.toLocaleString()} atoms at {fps} frames per second, drawn with {renderer === 'webgpu' ? 'WebGPU' : 'WebGL 2, the fallback renderer'}
                </div>
            )}
        </>
    );
}
