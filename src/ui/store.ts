import { useSyncExternalStore } from 'react';

/** A minimal observable store: one object, shallow patches, selector subscriptions. */
export interface Store<T> {
    get(): T;
    set(patch: Partial<T>): void;
    subscribe(listener: () => void): () => void;
}

export function createStore<T extends object>(initial: T): Store<T> {
    let state = initial;
    const listeners = new Set<() => void>();
    return {
        get: () => state,
        set(patch) {
            let changed = false;
            for (const key in patch) if (!Object.is(patch[key], state[key])) { changed = true; break; }
            if (!changed) return;
            state = { ...state, ...patch };
            listeners.forEach(l => l());
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

/** Subscribe a component to one slice. The selector must return a stored value, not a new object. */
export function useStore<T, S>(store: Store<T>, selector: (state: T) => S): S {
    return useSyncExternalStore(store.subscribe, () => selector(store.get()));
}
