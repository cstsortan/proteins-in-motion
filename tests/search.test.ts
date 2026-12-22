import { describe, expect, it } from 'vitest';
import { searchFeatured, textScore } from '../src/data/search';
import { FEATURED, featuredTarget, targetHash } from '../src/data/sources';
import { TOURS } from '../src/data/tours';
import { ReplayClock } from '../src/motion/player';

describe('search ranking', () => {
    it('orders exact, prefix, word and substring matches', () => {
        const exact = textScore('insulin', 'Insulin'), prefix = textScore('insu', 'Insulin'), word = textScore('kinase', 'ABL kinase with imatinib'), inside = textScore('globin', 'Haemoglobin');
        expect(exact).toBeGreaterThan(prefix);
        expect(prefix).toBeGreaterThan(word);
        expect(word).toBeGreaterThan(inside);
        expect(inside).toBeGreaterThan(0);
        expect(textScore('zzz', 'Insulin')).toBe(0);
        expect(textScore('', 'Insulin')).toBe(0);
        expect(textScore('a+b(', 'a+b( is not a pattern')).toBeGreaterThan(0); // query text is never treated as a regular expression
    });

    it('finds featured proteins by name, tag and PDB ID', () => {
        expect(searchFeatured('haemoglobin')[0]?.title).toBe('Haemoglobin');
        expect(searchFeatured('4hhb')[0]?.title).toBe('Haemoglobin');
        expect(searchFeatured('imatinib').some(h => h.title.includes('imatinib'))).toBe(true);
        expect(searchFeatured('qqqq')).toEqual([]);
    });
});

describe('curated content', () => {
    it('has 10 to 20 featured proteins with unique ids and a target each', () => {
        expect(FEATURED.length).toBeGreaterThanOrEqual(10);
        expect(FEATURED.length).toBeLessThanOrEqual(20);
        expect(new Set(FEATURED.map(f => f.id)).size).toBe(FEATURED.length);
        for (const f of FEATURED) expect(targetHash(featuredTarget(f))).toMatch(/^#\/(pdb|af|replay|live)\/.+/);
    });

    it('has at least three tours, each credited and reachable from a featured protein', () => {
        expect(TOURS.length).toBeGreaterThanOrEqual(3);
        for (const tour of TOURS) {
            expect(tour.steps.length).toBeGreaterThanOrEqual(3);
            expect(tour.sources.length).toBeGreaterThanOrEqual(1);
            for (const source of tour.sources) expect(source.url).toMatch(/^https:\/\//);
            expect(FEATURED.some(f => f.tour === tour.id)).toBe(true);
        }
    });
});

describe('replay clock', () => {
    it('advances at the chosen rate, loops, and stops when paused', () => {
        // 100 frames, 1000 ps apart, all of them already streamed in
        const clock = new ReplayClock({ frameCount: 100, loadedFrames: 100, meta: { frameIntervalPs: 1000 } } as never);
        clock.rate = 30;
        clock.playing = true;
        clock.tick(0.5);
        expect(clock.position).toBeCloseTo(15, 6);
        expect(clock.timePs).toBeCloseTo(15_000, 3);
        clock.tick(10);
        expect(clock.position).toBeGreaterThanOrEqual(0);
        expect(clock.position).toBeLessThanOrEqual(99);
        clock.playing = false;
        const before = clock.position;
        clock.tick(1);
        expect(clock.position).toBe(before);
    });
});
