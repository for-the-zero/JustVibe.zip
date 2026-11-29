export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const sign = (a: number) => (a > 0 ? 1 : a < 0 ? -1 : 0);
export const roundUnit = (n: number, u: number) => Math.floor(n / u + 0.5) * u;

export const lLerp = (list: number[], t: number) => {
    const i = clamp(t, 0, 1) * (list.length - 1);
    return lerp(list[Math.floor(i)], list[Math.ceil(i)], i % 1);
};
export const linearApproach = (a: number, b: number, d: number) => (b > a ? Math.min(a + d, b) : Math.max(a - d, b));
export const distance = (x1: number, y1: number, x2: number, y2: number) => Math.hypot(x2 - x1, y2 - y1);
export const mDist2 = (_p: number, x1: number, y1: number, x2: number, y2: number) =>
    Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
export const expApproach = (a: number, b: number, k: number) => b + (a - b) * Math.exp(-k);

export type Ease = (t: number) => number;
export const EASE: Record<string, Ease> = {
    linear: t => t,
    outCirc: t => Math.sqrt(1 - (t - 1) * (t - 1)),
    outQuad: t => -t * (t - 2),
    smooth: t => t * t * (2 * t - 3) * 2 + 1,
};

export class RNG {
    private s: number;
    constructor(seed = 1) {
        this.s = seed >>> 0;
    }
    private f() {
        this.s = (this.s + 0x6d2b79f5) >>> 0;
        let t = this.s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    random(a = 1, b?: number) {
        if (b === undefined) {
            b = a;
            a = 1;
        }
        return a + Math.floor(this.f() * (b - a + 1));
    }
    rand(a = 0, b = 1) {
        return a + this.f() * (b - a);
    }
    coin<T>(h: T, t: T): T {
        return this.f() > 0.5 ? h : t;
    }
    roll(chance = 0.5) {
        return this.f() < chance;
    }
    randFreq(freqs: number[]) {
        let sum = 0;
        for (const f of freqs) sum += f;
        let r = this.f() * sum;
        for (let i = 0; i < freqs.length; i++) {
            r -= freqs[i];
            if (r < 0) return i;
        }
        return freqs.length - 1;
    }
}