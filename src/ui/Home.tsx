import { app } from '../app/controller';
import { FEATURED, featuredTarget, targetHash, type Featured } from '../data/sources';
import { TOURS } from '../data/tours';
import { Search } from './Search';
import { useStore } from './store';

const withTour = FEATURED.filter(f => f.tour);
const withReplay = FEATURED.filter(f => f.replay && !f.tour);
const withLive = FEATURED.filter(f => f.live);
const rest = FEATURED.filter(f => !f.tour && !f.replay && !f.live);

export function Home() {
    const subject = useStore(app.store, s => s.subject);
    const replay = useStore(app.store, s => s.replay?.meta ?? null);
    return (
        <>
            <main className="home">
                <h1>Proteins are <em>never</em> still.</h1>
                <p className="home-lead">
                    See them the way biochemists do. Look up any structure in the Protein Data Bank or the AlphaFold Database, replay research simulations, and pull on a small protein while its physics is computed in your browser.
                </p>
                <Search />
                <div className="home-index">
                    <Group title="Guided tours" note="Narrated, a few minutes each">
                        {withTour.map(f => {
                            const tour = TOURS.find(t => t.id === f.tour)!;
                            return <Row key={f.id} featured={f} href={`#/tour/${tour.id}`} name={tour.title} blurb={tour.lead} />;
                        })}
                    </Group>
                    <Group title="Watch real simulations" note="Replayed from research datasets">
                        {withReplay.map(f => <Row key={f.id} featured={f} href={targetHash({ kind: 'replay', id: f.replay![0] })} />)}
                    </Group>
                    <Group title="Simulate live" note="Small proteins, computed as you watch">
                        {withLive.map(f => <Row key={f.id} featured={f} href={targetHash({ kind: 'live', id: f.live! })} />)}
                    </Group>
                    <Group title="Structures worth a look" note="Measured or predicted">
                        {rest.map(f => <Row key={f.id} featured={f} href={targetHash(featuredTarget(f))} />)}
                    </Group>
                </div>
            </main>
            {subject && (
                <p className="backdrop-note">
                    <strong>{subject.name}</strong>
                    {replay
                        ? <>A replay of {replay.source} simulation data, not computed live. <a href={targetHash(subject.target)}>Open it</a></>
                        : <>An experimental structure. <a href={targetHash(subject.target)}>Open it</a></>}
                </p>
            )}
        </>
    );
}

function Group({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
    return (
        <section className="index-group">
            <h2>{title} <span>{note}</span></h2>
            {children}
        </section>
    );
}

function Row({ featured, href, name, blurb }: { featured: Featured; href: string; name?: string; blurb?: string }) {
    return (
        <a className="index-row" href={href}>
            <span className="index-name">{name ?? featured.name}</span>
            <span className="index-marks">
                {featured.tour && <span className="mark mark-tour">Tour</span>}
                {featured.replay && <span className="mark mark-replay">Replay</span>}
                {featured.live && <span className="mark mark-live">Live</span>}
                {featured.alphafold && <span className="mark mark-predicted">Predicted</span>}
            </span>
            <span className="index-blurb">{blurb ?? featured.blurb}</span>
        </a>
    );
}
