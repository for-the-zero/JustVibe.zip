import { EASE, type Ease } from './math';

interface Tween {
    total: number;
    left: number;
    ease: Ease;
    set: (t: number) => void;
    done: (() => void) | null;
    resolve: () => void;
}

const list: Tween[] = [];

export function tween(dur: number, ease: Ease | keyof typeof EASE, set: (t: number) => void, done?: () => void) {
    return new Promise<void>(resolve => {
        list.push({ total: dur, left: dur, ease: typeof ease === 'string' ? EASE[ease] : ease, set, done: done ?? null, resolve });
    });
}

export const wait = (dur: number) => tween(dur, 'linear', () => {});

export function updateAnim(dt: number) {
    for (let i = 0; i < list.length; i++) {
        const w = list[i];
        w.left -= dt;
        if (w.left <= 0) {
            w.set(1);
            list.splice(i--, 1);
            w.done?.();
            w.resolve();
        } else w.set(w.ease(1 - w.left / w.total));
    }
}