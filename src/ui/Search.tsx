import { useEffect, useRef, useState } from 'react';
import { app } from '../app/controller';
import { search, type SearchHit, type SearchResults } from '../data/search';

const GROUPS: { id: SearchHit['group']; label: string }[] = [
    { id: 'featured', label: 'Featured here' },
    { id: 'protein', label: 'Proteins, from UniProt' },
    { id: 'structure', label: 'Experimental structures, from the Protein Data Bank' },
];

export function Search({ autoFocus = false }: { autoFocus?: boolean }) {
    const [query, setQuery] = useState('');
    const [results, setResults] = useState<SearchResults | null>(null);
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(0);
    const root = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const controller = new AbortController();
        // A short pause while typing keeps us from asking the databases about every keystroke.
        const timer = setTimeout(() => void search(query, r => { setResults(r); setActive(0); }, controller.signal), query.trim().length < 2 ? 0 : 160);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [query]);

    useEffect(() => {
        const close = (event: PointerEvent): void => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
        document.addEventListener('pointerdown', close);
        return () => document.removeEventListener('pointerdown', close);
    }, []);

    const hits = results?.hits ?? [];
    const ordered = GROUPS.flatMap(g => hits.filter(h => h.group === g.id));
    const choose = (hit: SearchHit, target = hit.target): void => {
        setOpen(false);
        setQuery('');
        app.go(target);
    };
    const onKeyDown = (event: React.KeyboardEvent): void => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive(a => Math.min(ordered.length - 1, a + 1)); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(a => Math.max(0, a - 1)); }
        else if (event.key === 'Enter' && ordered[active]) choose(ordered[active]);
        else if (event.key === 'Escape') setOpen(false);
    };
    const showPanel = open && query.trim().length >= 2 && results !== null && results.query === query.trim();
    // In the one-column layout the results would open below the fold, behind a phone's keyboard: bring the field to the top.
    useEffect(() => {
        if (showPanel && matchMedia('(max-width: 820px), (max-height: 520px)').matches) root.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, [showPanel]);

    return (
        <div className="search" ref={root}>
            <div className="search-field">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5 14 14" strokeLinecap="round" /></svg>
                <input
                    type="search" value={query} autoFocus={autoFocus} spellCheck={false} autoComplete="off"
                    placeholder="Protein, gene, disease or PDB ID"
                    aria-label="Search proteins" role="combobox" aria-expanded={showPanel} aria-controls="search-results" aria-activedescendant={ordered[active] ? `hit-${active}` : undefined}
                    onChange={event => { setQuery(event.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
                />
            </div>
            {showPanel && (
                <div className="search-results" id="search-results" role="listbox">
                    {GROUPS.map(group => {
                        const members = ordered.filter(h => h.group === group.id);
                        if (!members.length) return null;
                        return (
                            <div key={group.id}>
                                <div className="search-group">{group.label}</div>
                                {members.map(hit => {
                                    const index = ordered.indexOf(hit);
                                    return (
                                        <div key={hit.key} role="option" id={`hit-${index}`} aria-selected={index === active} className="hit" onPointerMove={() => setActive(index)} onClick={() => choose(hit)}>
                                            <span className="hit-title">{hit.title}</span>
                                            <span className="hit-badges">{hit.badges.join(', ')}</span>
                                            <span className="hit-detail">{hit.detail}</span>
                                            {hit.alternatives.map(alt => (
                                                <span key={alt.label} className="hit-alt">
                                                    <a href="#" onClick={event => { event.preventDefault(); event.stopPropagation(); choose(hit, alt.target); }}>{alt.label}</a>
                                                </span>
                                            ))}
                                        </div>
                                    );
                                })}
                            </div>
                        );
                    })}
                    {results.pending && <div className="search-note" role="status">Asking UniProt and the Protein Data Bank…</div>}
                    {!results.pending && !ordered.length && <div className="search-note">Nothing matched “{results.query}”. Try a protein name, a gene such as TP53, a disease, or a PDB ID such as 4HHB.</div>}
                    {results.failed.length > 0 && <div className="search-note">{results.failed.join(' and ')} did not answer, so some results are missing. Check your connection.</div>}
                </div>
            )}
        </div>
    );
}
