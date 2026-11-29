import { parseProp, TAG_PROPS, type Arg, type Prop } from './prop';
import { LANG, Q, REF_NAME } from './const';
import { mDist2, roundUnit, type RNG } from './math';

export interface Cell {
    id: number;
    x: number;
    y: number;
    next: number[];
    prev: number[];
    propList: Prop[];
    traps: string[];
    label: string;
}

export interface PlayerInfo {
    name: string;
    skin: string;
    color: string;
}

export interface MapData {
    playerData: PlayerInfo[];
    decoData: unknown[][];
    mapData: unknown[];
}

export interface Icon {
    key: string;
    x: number;
    y: number;
    rot: number;
}
export interface Deco {
    key: string;
    x: number;
    y: number;
    w: number;
    h: number;
    flip: boolean;
    rot: number;
}
export interface Zone {
    x: number;
    y: number;
    w: number;
    h: number;
    lw: number;
}
export interface WorldText {
    text: string;
    x: number;
    y: number;
    color: string;
    rot: number;
}

export interface BuiltMap {
    cells: Cell[];
    byLabel: Record<string, Cell>;
    players: PlayerInfo[];
    tiles: { q: number; x: number; y: number; rot: number }[];
    links: { x: number; y: number; rot: number }[];
    icons: Icon[];
    decos: Deco[];
    zones: Zone[];
    texts: WorldText[];
    center: { x: number; y: number };
}

const NORMAL_TEXT = '#0d0d0d';
const INSTANT_TEXT = '#420000';

const fmt = (tpl: string, ...args: (string | number)[]) => {
    let i = 0;
    return tpl.replace(/%[ds]/g, () => String(args[i++]));
};

export function buildMap(data: MapData, rng: RNG): BuiltMap {
    const cells: Cell[] = [];
    const byLabel: Record<string, Cell> = {};
    const tiles: BuiltMap['tiles'] = [];
    const nextRaw: Arg[][] = [];
    const rawProps: Prop[][] = [];
    const center = { x: 0, y: 0 };
    let x = 0;
    let y = 0;

    data.mapData.forEach((entry, i) => {
        const d = entry as Record<string, unknown>;
        const arr = Array.isArray(entry) ? (entry as number[]) : null;
        const xa = arr ? (arr[0] ?? 0) : typeof d.dx === 'number' ? (d.dx as number) : 0;
        const ya = arr ? (arr[1] ?? 0) : typeof d.dy === 'number' ? (d.dy as number) : 0;
        x = arr || typeof d.x !== 'number' ? x + xa : (d.x as number);
        y = arr || typeof d.y !== 'number' ? y + ya : (d.y as number);
        const id = i + 1;
        const props = parseProp(typeof d.prop === 'string' ? (d.prop as string) : undefined);
        rawProps.push(props);
        const cell: Cell = { id, x, y, next: [], prev: [], propList: [], traps: [], label: '' };
        const nextArgs: Arg[] = [];
        for (const p of props) {
            if (p.name === 'label') cell.label = String(p.args[0]);
            else if (p.name === 'trap') cell.traps.push(String(p.args[0]));
            else if (p.name === 'next') nextArgs.push(...p.args);
            else if (p.name === 'center') {
                center.x = x;
                center.y = y;
            }
            if (!TAG_PROPS.has(p.name)) cell.propList.push(p);
        }
        nextRaw.push(nextArgs);
        cells.push(cell);
        if (cell.label) byLabel[cell.label] = cell;
        tiles.push({ q: i % 6, x: x + rng.rand(-0.01, 0.01), y: y + rng.rand(-0.01, 0.01), rot: rng.rand(-0.03, 0.03) });
    });

    // resolve next / teleport / exit targets that are labels
    cells.forEach((cell, i) => {
        for (const a of nextRaw[i]) {
            const target = typeof a === 'number' ? cells[a - 1] : byLabel[String(a)];
            if (!target) throw new Error(`bad next target on cell ${cell.id}`);
            cell.next.push(target.id);
        }
        for (const p of cell.propList) {
            if (p.name === 'teleport' && typeof p.args[0] === 'string') {
                const t = byLabel[p.args[0]];
                if (t) p.args[0] = t.id;
                else if (/^\d+$/.test(p.args[0])) p.args[0] = Number(p.args[0]);
                else throw new Error(`bad teleport target ${p.args[0]} on cell ${cell.id}`);
            }
            if (p.name === 'exit' && typeof p.args[1] === 'string') {
                const t = byLabel[p.args[1]];
                if (t) p.args[1] = t.id;
                else if (/^\d+$/.test(p.args[1])) p.args[1] = Number(p.args[1]);
                else throw new Error(`bad exit target ${p.args[1]} on cell ${cell.id}`);
            }
        }
    });

    // auto next + links + prev
    const links: BuiltMap['links'] = [];
    for (let i = 0; i < cells.length - 1; i++) {
        const c = cells[i];
        if (c.next.length === 0 && mDist2(0, c.x, c.y, cells[i + 1].x, cells[i + 1].y) <= 1.026) c.next.push(i + 2);
    }
    for (const c of cells) {
        for (const n of c.next) {
            const t = cells[n - 1];
            t.prev.push(c.id);
            if (mDist2(0, c.x, c.y, t.x, t.y) <= 1.026) {
                const rot = roundUnit(Math.atan2(t.y - c.y, t.x - c.x) + 1.5708, 1.5708);
                links.push({ x: (c.x + t.x) / 2, y: (c.y + t.y) / 2, rot });
            }
        }
    }

    // prop display texts + icons
    const icons: Icon[] = [];
    const texts: WorldText[] = [];
    cells.forEach((cell, i) => {
        for (const p of rawProps[i]) {
            const color = p.instant ? INSTANT_TEXT : NORMAL_TEXT;
            const put = (t: string, rot = 0) => texts.push({ text: t, x: cell.x, y: cell.y, color, rot });
            switch (p.name) {
                case 'text':
                    put(String(p.args[0]));
                    break;
                case 'step':
                    put(fmt(LANG.prop_step, p.args[0] as number));
                    icons.push({ key: 'moveF', x: cell.x - 0.26, y: cell.y - 0.26, rot: 0 });
                    break;
                case 'move': {
                    const dist = p.args[0] as number;
                    const who = REF_NAME[String(p.args[1])] ?? '';
                    put(fmt(dist >= 0 ? LANG.prop_move_f : LANG.prop_move_b, who, Math.abs(dist)));
                    let rot = 0;
                    if (p.args[1] === '@self') {
                        const nb = dist > 0 ? cells[i + 1] : cells[i - 1];
                        if (nb) rot = Math.atan2(dist > 0 ? nb.y - cell.y : cell.y - nb.y, dist > 0 ? nb.x - cell.x : cell.x - nb.x);
                    }
                    icons.push({ key: dist > 0 ? 'moveF' : 'moveB', x: cell.x - 0.26, y: cell.y - 0.26, rot });
                    break;
                }
                case 'teleport':
                    put(LANG.play_teleport);
                    icons.push({ key: 'warn', x: cell.x - 0.26, y: cell.y - 0.26, rot: 0 });
                    break;
                case 'stop':
                    put(LANG.prop_stop);
                    icons.push({ key: 'warn', x: cell.x - 0.26, y: cell.y - 0.26, rot: 0 });
                    break;
                case 'reverse':
                    put(LANG.prop_reverse);
                    icons.push({ key: 'warn', x: cell.x - 0.26, y: cell.y - 0.26, rot: 0 });
                    break;
                case 'diceMod':
                    put(LANG.prop_diceMod.replace('%s%s', `${p.args[0]}${p.args[1]}`));
                    icons.push({ key: 'warn', x: cell.x - 0.26, y: cell.y - 0.26, rot: 0 });
                    break;
                case 'exTurn': {
                    const c = p.args[0] as number;
                    put(fmt(c > 0 ? LANG.prop_exTurn_extra : LANG.prop_exTurn_skip, Math.abs(c)));
                    icons.push({ key: 'warn', x: cell.x - 0.26, y: cell.y - 0.26, rot: 0 });
                    break;
                }
                case 'swap':
                    put(LANG.prop_swap);
                    icons.push({ key: 'warn', x: cell.x - 0.26, y: cell.y - 0.26, rot: 0 });
                    break;
                case 'exit':
                    put(LANG.prop_exit);
                    icons.push({ key: 'warn', x: cell.x - 0.26, y: cell.y - 0.26, rot: 0 });
                    break;
            }
        }
    });

    // deco commands from the map file
    const decos: Deco[] = [];
    const zones: Zone[] = [];
    let lw = 0.1;
    for (const cmd of data.decoData) {
        const c = cmd as unknown[];
        switch (c[0]) {
            case 'setLW':
                lw = c[1] as number;
                break;
            case 'dRect':
                zones.push({ x: c[1] as number, y: c[2] as number, w: c[3] as number, h: c[4] as number, lw });
                break;
            case 'mDrawQ': {
                // GC.mDrawQ(tex, quad, x, y, angle, sx, sy, ox, oy) — sy defaults to sx
                const key = String(c[2]).replace('QUAD.world.', '');
                const q = Q[key];
                const angle = (c[5] as number) ?? 0;
                const kx = (c[6] as number) ?? 1;
                const ky = (c[7] as number) ?? kx;
                decos.push({
                    key,
                    x: c[3] as number,
                    y: c[4] as number,
                    w: q[2] * Math.abs(kx),
                    h: q[3] * Math.abs(ky),
                    flip: kx < 0,
                    rot: angle,
                });
                break;
            }
        }
    }

    return { cells, byLabel, players: data.playerData, tiles, links, icons, decos, zones, texts, center };
}