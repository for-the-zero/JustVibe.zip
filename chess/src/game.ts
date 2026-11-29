import { C, DESIGN_H, DESIGN_W, LANG } from './const';
import { RNG, expApproach } from './math';
import { buildMap, type BuiltMap, type MapData, type PlayerInfo } from './map';
import { Player } from './player';
import { wait } from './anim';

export interface PopText { text: string; x: number; y: number; k: number; duration: number; t: number; }
export interface LogEntry { parts: { text: string; color: string }[]; }

export class Game {
    map!: BuiltMap;
    players: Player[] = [];
    rng = new RNG();
    rd = { lock: false, step: false, player: 1 };
    result: Player | false = false;
    selectedPlayer: Player | false | undefined = undefined;
    popTexts: PopText[] = [];
    hisLog: LogEntry[] = [];
    drawOrder: Player[] = [];
    // camera: px per world unit (k), target world center (tx,ty), current (x,y)
    cam = { x: 0, y: 0, tx: 0, ty: 0, k: 100, k0: 100, moveSpeed: 6, minK: 10, maxK: 200 };
    onWin: ((winner: Player) => void) | null = null;
    onSelectMode: ((on: boolean) => void) | null = null;
    onTurnChange: ((p: Player) => void) | null = null;
    bgTime = 0;
    // 上一名玩家投出的骰子点数，用于避免重复（2人以上时生效）
    lastDiceValue: number | undefined = undefined;
    // 局域网联机：由房主服务器 authoritative 驱动
    multiplayer = false;      // 是否联机模式
    waitingForRoll = false;   // 是否在等待当前玩家发出掷骰指令
    winners: Player[] = [];   // 已到达终点的玩家（联机模式全员到齐才算结束）
    private rollResolve: (() => void) | null = null;

    /** 房主服务器收到当前玩家的掷骰指令后调用，推进该回合。 */
    resolveRoll() {
        this.waitingForRoll = false;
        const resolve = this.rollResolve;
        this.rollResolve = null;
        resolve?.();
    }

    build(data: MapData, seed?: number, playerData?: PlayerInfo[]) {
        if (seed !== undefined) this.rng = new RNG(seed);
        this.map = buildMap(data, this.rng);
        // 服务器 authoritative 模式下，以加入房间的玩家列表为准（顺序即玩家 id），忽略地图自带的 playerData
        const pd = playerData ?? (this.map.players as PlayerInfo[]);
        this.players = pd.map((d, i) => new Player(this, i + 1, {
            ...d,
            color: d.color.startsWith('COLOR.') ? C[d.color.slice(6)] ?? C.dL : d.color,
        }));
        this.players.forEach(p => {
            const cell = this.map.cells[0];
            p.location = 1;
            p.x += cell.x;
            p.y += cell.y;
            [p.nextLocation, p.curDir] = this.getNext(p.location, p.moveDir);
            const nextCell = this.map.cells[p.nextLocation - 1];
            p.faceDir = p.x <= nextCell.x ? 1 : -1;
            p.dice.x = p.x;
            p.dice.y = p.y;
        });
        this.sortPlayerLayer();
        // frame the whole board: centre the camera on the cells' bounding box
        // and pick a k so the board fills the screen with a small margin
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const c of this.map.cells) {
            minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x);
            minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y);
        }
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        const worldW = Math.max(1, maxX - minX + 1), worldH = Math.max(1, maxY - minY + 1);
        const kx = DESIGN_W / worldW / 1.12, ky = DESIGN_H / worldH / 1.12;
        const k = Math.max(this.cam.minK, Math.min(this.cam.maxK, Math.min(kx, ky)));
        this.cam.k = this.cam.k0 = k;
        this.cam.x = this.cam.tx = cx;
        this.cam.y = this.cam.ty = cy;
    }

    update(dt: number) {
        const c = this.cam;
        c.x = expApproach(c.x, c.tx, dt * c.moveSpeed);
        c.y = expApproach(c.y, c.ty, dt * c.moveSpeed);
        c.k = expApproach(c.k, c.k0, dt * c.moveSpeed);
        for (let i = this.popTexts.length - 1; i >= 0; i--) {
            this.popTexts[i].t += dt / this.popTexts[i].duration;
            if (this.popTexts[i].t >= 1) this.popTexts.splice(i, 1);
        }
    }

    addPopText(text: string, x: number, y: number, duration = 2) {
        this.popTexts.push({ text, x, y, k: .008, duration, t: 0 });
    }

    sortPlayerLayer() {
        this.drawOrder = [...this.players].sort((a, b) => b.y - a.y);
    }

    focusPlayer(id: number) {
        const p = this.players[id - 1];
        this.cam.tx = p.x;
        this.cam.ty = p.y;
    }

    getNext(id: number, dir: 'next' | 'prev'): [number, 'next' | 'prev'] {
        if (!dir) return [id, dir];
        const cell = this.map.cells[id - 1];
        let d = dir;
        if (cell[d].length === 0) d = d === 'next' ? 'prev' : 'next';
        if (cell[d].length === 0) return [id, d];
        return [cell[d][0], d];
    }

    startRound(): boolean {
        if (this.result) return false;
        if (this.rd.lock) return false;
        this.focusPlayer(this.rd.player);
        this.roundThread();
        return true;
    }

    step(): boolean {
        if (this.result) return false;
        if (this.rd.step) return false;
        this.rd.step = true;
        return true;
    }

    async roundThread() {
        this.rd.lock = true;
        while (!this.result) {
            const p = this.players[this.rd.player - 1];
            // 局域网联机：服务器 authoritative，等待当前玩家（rd.player）发出掷骰指令；
            // 其它玩家不能行动，UI 显示当前行动玩家名（通过 onTurnChange 广播）。
            if (this.multiplayer) {
                // 已到达终点的玩家跳过回合；全员到齐则对局结束
                if (this.winners.length >= this.players.length) { this.rd.lock = false; return; }
                if (this.winners.includes(p)) {
                    do { this.rd.player = this.rd.player % this.players.length + 1; }
                    while (this.winners.includes(this.players[this.rd.player - 1]));
                    continue;
                }
                this.waitingForRoll = true;
                this.onTurnChange?.(p);
                await new Promise<void>((resolve) => {
                    this.rollResolve = resolve;
                });
                this.waitingForRoll = false;
            }
            p.roll(this.players.length > 1 ? this.lastDiceValue : undefined);
            while (p.dice.animState !== 'bounce') await wait(.05);
            this.lastDiceValue = p.dice.value;
            this.log([p, LANG.log_dice.replace('%d', String(p.dice.value))]);
            if (Math.abs(p.dice.value) >= 1) await p.move(p.dice.value, false);
            while (this.players.some(q => q.moving)) await wait(.05);
            for (const q of this.players) {
                if (q.cell.propList.some(pp => pp.name === 'win') && !this.winners.includes(q)) {
                    // 联机模式：先抵达者广播庆祝，对局继续直到全员到齐
                    if (this.multiplayer) { this.winners.push(q); this.onWin?.(q); }
                    else { this.finish(q); return; }
                }
            }
            // 单机模式：回合结束后切换到下一位玩家，释放锁，等待用户手动触发下一回合
            if (!this.multiplayer) {
                if (p.extraTurn > 0) {
                    p.extraTurn -= 1;
                } else {
                    for (;;) {
                        this.rd.player = this.rd.player % this.players.length + 1;
                        const q = this.players[this.rd.player - 1];
                        if (q.extraTurn >= 0) break;
                        q.extraTurn += 1;
                    }
                }
                this.rd.lock = false;
                return;
            }
            if (p.extraTurn > 0) {
                p.extraTurn -= 1;
            } else {
                for (;;) {
                    this.rd.player = this.rd.player % this.players.length + 1;
                    const q = this.players[this.rd.player - 1];
                    if (q.extraTurn >= 0) break;
                    q.extraTurn += 1;
                }
            }
            while (this.players[this.rd.player - 1].dice.animState !== 'hide') await wait(.05);
        }
        this.rd.lock = false;
    }


    finish(winner: Player) {
        this.result = winner;
        this.onWin?.(winner);
    }

    async parsePlayer(P: Player, str: string): Promise<Player | false> {
        if (str === '@self') return P;
        if (str.startsWith('@spec')) {
            const ex = str.endsWith('_ex');
            const kind = str.replace('_ex', '');
            for (const q of this.players) {
                let ok = kind === '@spec';
                if (kind === '@spec_free') ok = q.onTrap() === false;
                if (kind === '@spec_trap_jail') ok = q.onTrap() === 'jail';
                if (kind === '@spec_trap_hosp') ok = q.onTrap() === 'hosp';
                if (ex && q === P) ok = false;
                q.canBeSelected = ok;
            }
            if (!this.players.some(q => q.canBeSelected)) return false;
            this.selectedPlayer = false;
            this.onSelectMode?.(true);
            while (!this.selectedPlayer) await wait(.05);
            const chosen = this.selectedPlayer as Player;
            chosen.face = 'selected';
            for (const q of this.players) q.canBeSelected = false;
            this.onSelectMode?.(false);
            this.selectedPlayer = undefined;
            await wait(.62);
            chosen.face = 'normal';
            return chosen;
        }
        const n = this.players.length;
        switch (str) {
            case '@random': return this.players[this.rng.random(n) - 1];
            case '@random_ex': {
                let r = this.rng.random(n - 1);
                if (r >= P.id) r += 1;
                return this.players[r - 1];
            }
            case '@first':
            case '@last': {
                let best: Player | false = false;
                for (const q of this.players) {
                    if (q.onTrap()) continue;
                    if (!best || (str === '@first') === (q.location < best.location)) best = q;
                }
                return best;
            }
            case '@next': return this.players[P.id < n ? P.id : 0];
            case '@prev': return this.players[P.id > 1 ? P.id - 2 : n - 1];
            case '@front':
            case '@behind': {
                const list = this.players.filter(q => !q.onTrap())
                    .sort((a, b) => a.location - b.location || a.id - b.id);
                const i = list.indexOf(P);
                if (i < 0) return false;
                if (str === '@front') return i < list.length - 1 ? list[i + 1] : false;
                return i > 0 ? list[i - 1] : false;
            }
            default: return this.players[P.id % n];
        }
    }

    log(parts: (Player | string)[]) {
        const entry: LogEntry = { parts: [] };
        for (const part of parts) {
            if (typeof part === 'string') entry.parts.push({ text: part, color: C.D });
            else {
                entry.parts.push({ text: part.name, color: part.color });
            }
        }
        if (this.hisLog.length >= 26) this.hisLog.shift();
        this.hisLog.push(entry);
    }
}