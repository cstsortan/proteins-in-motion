/**
 * Visit counting. The published site loads a cookieless counter (Umami, on the author's own server;
 * see vite.config.ts) that records visits and the four actions below. It is not there when
 * developing, and a browser may block it, so nothing here may throw or be waited for.
 */
import { featuredFor, type Target } from '../data/sources';

type Action = 'protein-opened' | 'replay-played' | 'live-pulled' | 'tour-started';
type Counter = { track(name: string, data: Record<string, string>): unknown };

export function count(action: Action, data: Record<string, string>): void {
    try {
        (window as { umami?: Counter }).umami?.track(action, data);
    } catch { /* not counted, and that is fine */ }
}

/**
 * What is reported about an opened protein: which featured entry it is, or only that it was some
 * other one. Never the identifier a visitor looked up, and never what they typed.
 */
export const openedLabel = (target: Target): string => featuredFor(target)?.id ?? 'other';
