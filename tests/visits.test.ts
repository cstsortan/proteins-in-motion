import { afterEach, describe, expect, it, vi } from 'vitest';
import { count, openedLabel } from '../src/app/visits';

afterEach(() => vi.unstubAllGlobals());

describe('visit counting', () => {
    it('names a featured protein and nothing else', () => {
        expect(openedLabel({ kind: 'pdb', id: '6vxx' })).toBe('spike');
        expect(openedLabel({ kind: 'replay', id: 'mdcath-1ak2A00-320' })).toBe('adenylate-kinase');
        expect(openedLabel({ kind: 'pdb', id: '4INS' })).toBe('other');
        expect(openedLabel({ kind: 'alphafold', id: 'P69905' })).toBe('other');
    });

    it('passes the action to the counter when there is one', () => {
        const track = vi.fn();
        vi.stubGlobal('window', { umami: { track } });
        count('tour-started', { id: 'oxygen' });
        expect(track).toHaveBeenCalledWith('tour-started', { id: 'oxygen' });
    });

    it('does nothing when the counter is missing, blocked or broken', () => {
        expect(() => count('live-pulled', { id: '1l2y' })).not.toThrow(); // no window at all
        vi.stubGlobal('window', {});
        expect(() => count('live-pulled', { id: '1l2y' })).not.toThrow();
        vi.stubGlobal('window', { umami: { track: () => { throw new Error('blocked'); } } });
        expect(() => count('live-pulled', { id: '1l2y' })).not.toThrow();
    });
});
