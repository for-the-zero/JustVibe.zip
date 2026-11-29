import type { MapData, PlayerInfo } from './map';
import { RNG } from './math';

/**
 * 随机棋盘：单位网格自避行走（四方向），强直行偏好使路线规整。
 * 事件重心：后退连锁（传送/后退 move）+ 惩罚，前进收益克制。
 * 传送约束：向前不超过 10 格，可向后传送。
 */
export function generateMap(rng: RNG, players: PlayerInfo[], minCells = 42, maxCells = 70): MapData {
    let pts: { x: number; y: number }[] = [];
    let longest: { x: number; y: number }[] = [];
    const dirs: [number, number][] = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    const target = rng.random(minCells, maxCells);

    for (let attempt = 0; attempt < 80; attempt++) {
        const trial: { x: number; y: number }[] = [{ x: 0, y: 0 }];
        const occupied = new Set([`0,0`]);
        let x = 0, y = 0;
        let lastDir = dirs[0];
        const need = Math.min(minCells, target);
        while (trial.length < need) {
            // 高概率直行，拐弯时优先同向转弯，路线更规整
            let cand: [number, number][];
            if (rng.roll(0.78)) {
                cand = [lastDir, ...dirs.filter(d => d[0] !== -lastDir[0] || d[1] !== -lastDir[1])];
            } else {
                const left: [number, number] = [-lastDir[1], lastDir[0]];
                const right: [number, number] = [lastDir[1], -lastDir[0]];
                cand = rng.roll(0.5) ? [left, right, lastDir] : [right, left, lastDir];
            }
            let moved = false;
            for (const [dx, dy] of cand) {
                const nx = x + dx, ny = y + dy;
                const key = `${nx},${ny}`;
                if (!occupied.has(key)) {
                    x = nx; y = ny;
                    occupied.add(key);
                    trial.push({ x, y });
                    lastDir = [dx, dy];
                    moved = true;
                    break;
                }
            }
            if (!moved) {
                // 受困时尝试任意可行方向，避免过早断路
                const alt = [...dirs];
                for (let i = alt.length - 1; i > 0; i--) {
                    const j = Math.floor(rng.rand() * (i + 1));
                    [alt[i], alt[j]] = [alt[j], alt[i]];
                }
                for (const [dx, dy] of alt) {
                    const nx = x + dx, ny = y + dy;
                    const key = `${nx},${ny}`;
                    if (!occupied.has(key)) {
                        x = nx; y = ny;
                        occupied.add(key);
                        trial.push({ x, y });
                        lastDir = [dx, dy];
                        moved = true;
                        break;
                    }
                }
                if (!moved) break;
            }
        }
        if (trial.length > longest.length) longest = trial;
        if (trial.length >= need) { pts = trial; break; }
    }

    if (pts.length === 0 && longest.length >= 2) pts = longest;

    const n = pts.length;
    const props: string[][] = Array.from({ length: n }, () => []);
    const used = new Set<number>();

    props[0].push('label,起点', 'text,起点');
    props[n - 1].push('label,终点', 'text,终点', 'win');
    props[Math.floor(n / 2)].push('center');

    // 后退传送链：落地可继续后退（传送/后退），形成连锁；链长<=3，teleportDepth 限制内
    for (let c = 0, made = 0; c < 10 && made < Math.max(2, Math.floor(n / 18)); c++) {
        let idx = rng.random(Math.floor(n * 0.2), n - 4);
        if (used.has(idx)) continue;
        const seq: number[] = [];
        for (let k = 0; k < rng.random(2, 3) && idx > 4; k++) {
            if (used.has(idx)) break;
            seq.push(idx);
            used.add(idx);
            idx -= rng.random(3, 8);
        }
        if (seq.length < 2) { for (const i of seq) used.delete(i); continue; }
        seq.forEach((i, k) => {
            props[i].push(`label,回${i}`);
            if (k < seq.length - 1) {
                props[i].push(`teleport,回${seq[k + 1]}`);
            } else {
                // 链末端再后退或惩罚，延续退路
                if (i >= 5 && rng.roll(0.6)) props[i].push(`move,-${rng.random(1, 3)},@self`);
                else props[i].push(rng.roll(0.5) ? 'exTurn,-1' : 'stop');
            }
        });
        made++;
    }

    // 后退跳板：向后传送到前方较近的后退源格，触发后退连锁
    for (let c = 0, made = 0; c < n && made < Math.max(1, Math.floor(n / 22)); c++) {
        const i = rng.random(6, n - 4);
        if (used.has(i)) continue;
        let t = -1;
        for (let j = i - 2; j >= Math.max(2, i - 12); j--) {
            if (props[j].some(p => p.startsWith('label,回'))) { t = j; break; }
        }
        if (t < 0) continue;
        props[i].push(`teleport,回${t}`);
        used.add(i);
        made++;
    }

    // 少量前进传送：向前最多 10 格，落点优先为后退格以形成“前进→后退”连锁
    for (let i = 4, made = 0; i < n - 6 && made < Math.max(1, Math.floor(n / 20)); i++) {
        if (used.has(i) || !rng.roll(0.08)) continue;
        const maxAhead = Math.min(10, n - 3 - i);
        if (maxAhead < 2) continue;
        let dest = -1;
        for (let j = i + 2; j <= i + maxAhead; j++) {
            if (props[j].some(p => p.startsWith('move,-') || p.startsWith('teleport,回'))) { dest = j; break; }
        }
        if (dest < 0) dest = i + rng.random(2, maxAhead);
        props[i].push(`teleport,${dest + 1}`); // 传送目标为格号(1-based)
        used.add(i);
        made++;
    }

    // 散布事件：偏向后退与惩罚，少量前进；后退目标尽量保持安全避免来回
    for (let i = 2; i < n - 2; i++) {
        if (used.has(i)) continue;
        const r = rng.rand();
        if (r < 0.12) {
            continue;
        } else if (r < 0.60) {
            const back = rng.random(1, 4);
            const t = i - back;
            if (t < 2) continue;
            props[i].push(`move,-${back},@self`);
            used.add(i);
            // 落点若尚无事件则倾向留空，降低互弹；但不强制占用（允许落入后退连锁源）
            if (!used.has(t) && rng.roll(0.55)) used.add(t);
        } else if (r < 0.74) {
            // 少量前进（克制）
            if (rng.roll(0.5)) props[i].push(`move,${rng.random(1, 2)},@self`);
            else props[i].push(`step,${rng.random(1, 2)}`);
            used.add(i);
        } else {
            const rr = rng.rand();
            if (rr < 0.45) props[i].push('exTurn,-1');
            else if (rr < 0.78) props[i].push(`diceMod,-,${rng.random(1, 3)}`);
            else props[i].push('stop');
            used.add(i);
        }
    }

    const decoData = [
        ['setLW', 0.1],
        ['mDrawQ', 'TEX.world.default', 'QUAD.world.start', pts[0].x, pts[0].y - 1.7, 0, 0.0078125],
        ['mDrawQ', 'TEX.world.default', 'QUAD.world.finish', pts[n - 1].x, pts[n - 1].y + 1.7, 0, -0.0078125, 0.0078125],
    ];

    return {
        playerData: players.map(p => ({ name: p.name, skin: p.skin, color: p.color })),
        decoData,
        mapData: pts.map((p, i) => {
            const cell: Record<string, unknown> = { x: p.x, y: p.y };
            if (props[i].length) cell.prop = props[i].join(' ');
            return cell;
        }),
    };
}
