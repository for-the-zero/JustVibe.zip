import { tween, wait } from './anim';
import { LANG, PIECE_SIZE, type SkinFace } from './const';
import { lerp, lLerp, linearApproach, sign } from './math';
import { runProp } from './prop';
import type { Game } from './game';
import type { Cell } from './map';

const DICE_GROW = .18, DICE_FLY = .40, DICE_ROLL = .90, DICE_BOUNCE = .45, DICE_HIDE = .50;
const STEP_TIME = .26, STEP_HEIGHT = 1.5;
const POINTS = [1, 2, 3, 4, 5, 6, 7];
const WEIGHTS = [1, 1, 1, 1, 1, 1, .01];
const FADE_CURVE = [1, 1, .7, .4, 0];

export interface Dice { x: number; y: number; size: number; value: number; alpha: number; animState: 'hide' | 'roll' | 'bounce' | 'fade'; }

export class Player {
    id = 0;
    name = '';
    skin = '';
    color = '';
    size = PIECE_SIZE / 256;
    faceDir = 1;
    face: SkinFace = 'normal';
    location = 1;
    moveDir: 'next' | 'prev' = 'next';
    curDir: 'next' | 'prev' = 'next';
    nextLocation = 1;
    x = 0;
    y = 0;
    extraTurn = 0;
    stepRemain = 0;
    moving = false;
    teleporting = false;
    teleportDepth = 0;
    canBeSelected = false;
    hospitalized = false;   // 第一次到医院住院，第二次到医院才出院
    jailed = false;         // 第一次进监狱坐牢，第二次进监狱才出狱
    diceMod: [string, number][] = [];
    dice: Dice = { x: 0, y: 0, size: 1, value: 1, alpha: 1, animState: 'hide' };

    constructor(private game: Game, id: number, data: { name: string; skin: string; color: string }) {
        this.id = id;
        this.name = data.name;
        this.skin = data.skin;
        this.color = data.color;
        this.x = (id - 1) % 2 === 0 ? -.26 : .26;
        this.y = (id - 1) % 4 <= 1 ? -.26 : .26;
    }

    get cell(): Cell { return this.game.map.cells[this.location - 1]; }

    onTrap(): string | false {
        return this.cell.traps[0] ?? false;
    }

    popText(t: string | { text: string; x?: number; y?: number; duration?: number }) {
        const o = typeof t === 'string' ? { text: t } : t;
        this.game.addPopText(o.text, this.x + (o.x ?? 0), this.y + (o.y ?? 0), o.duration ?? 2);
    }

    async roll(excludeValue?: number) {
        const d = this.dice;
        if (d.animState !== 'hide') return;
        d.animState = 'roll';
        const dist = this.game.rng.rand(.62, 1.26);
        const rot = this.game.rng.rand(0, -3.1416);
        // dice offset is relative to the player — start from (0,0) so ui.ts's
        // `p.x + d.x` placement lands beside the figure, not doubled away.
        const ex = dist * Math.cos(rot);
        const ey = dist * Math.sin(rot) * .5;
        const sx = 0, sy = 0;
        let clipTime = 0, valueIndex = 0;
        d.alpha = 1;

        const grow = tween(DICE_GROW, 'smooth', t => { d.size = .4 + .6 * t; });
        const fly = tween(DICE_FLY, 'linear', t => {
            d.x = lerp(sx, ex, t);
            d.y = lerp(sy, ey, t) + t * (t - 1) * 2.6;
        });
        const value = tween(DICE_ROLL, 'outCirc', t => {
            while (t > clipTime) {
                clipTime = t + 1 / 64;
                let r = 0;
                // 2人以上时，本次投出的点数不能与上一回合玩家相同
                do r = this.game.rng.randFreq(WEIGHTS); while (r === valueIndex || (excludeValue !== undefined && POINTS[r] === excludeValue));
                valueIndex = r;
                d.value = POINTS[r];
            }
        }, () => {
            if (this.diceMod.length) {
                const [op, num] = this.diceMod.shift()!;
                this.popText({ text: op + num, x: d.x - this.x, y: d.y - this.y + 0.2, duration: 1 });
                switch (op) {
                    case '+': d.value += num; break;
                    case '-': d.value -= num; break;
                    case '*': d.value *= num; break;
                    case '/': d.value /= num; break;
                    case '^': d.value = Math.pow(d.value, num); break;
                }
                d.value = sign(d.value) * Math.floor(Math.abs(d.value) + .00001);
            }
        });

        await Promise.all([grow, fly, value]);

        d.animState = 'bounce';
        await tween(DICE_BOUNCE, 'linear', t => { d.size = 1 + Math.sin(t * 26) / (1 + 62 * t); });
        d.animState = 'fade';
        await tween(DICE_HIDE, 'linear', t => { d.alpha = lLerp(FADE_CURVE, t); });
        d.animState = 'hide';
    }

    move(stepCount: number, manual = false) {
        this.stepRemain = stepCount;
        if (this.moving) {
            // 已在移动中：覆盖 stepRemain 并更新朝向，moveThread 循环会读取新值继续走
            this.curDir = stepCount > 0 ? 'next' : 'prev';
            this.face = this.curDir === this.moveDir ? 'forward' : 'backward';
        } else {
            return this.moveThread(stepCount, manual);
        }
    }

    async moveThread(stepCount: number, manual: boolean) {
        this.moving = true;
        this.game.rd.step = false;
        // 初始方向由 stepCount 符号决定；不再使用 getNext（它会在无后退路径时翻转方向）
        this.curDir = stepCount > 0 ? 'next' : 'prev';

        while (Math.abs(this.stepRemain) >= 1) {
            // 按当前方向取下一格；不翻转方向（getNext 会在无出口时翻转，导致 move 后退变前进）
            const exits = this.game.map.cells[this.location - 1][this.curDir];
            if (exits.length === 0) break;
            const nextLoc = exits[0];
            this.nextLocation = nextLoc; // 同步更新，供 UI 徽章 / 镜头预览
            const cell = this.game.map.cells[nextLoc - 1];
            const sx = this.x, sy = this.y;
            const ex = cell.x + this.game.rng.rand(-.15, .15);
            const ey = cell.y + this.game.rng.rand(-.15, .15);
            this.faceDir = sx <= ex ? 1 : -1;
            if (manual) {
                while (!this.game.rd.step) await wait(.05);
                this.game.rd.step = false;
            }
            await tween(STEP_TIME, 'linear', t => {
                this.x = lerp(sx, ex, t);
                this.y = lerp(sy, ey, t) + t * (t - 1) * STEP_HEIGHT;
            });
            this.location = nextLoc;
            this.game.focusPlayer(this.id);
            this.stepRemain = linearApproach(this.stepRemain, 0, 1);
            this.game.sortPlayerLayer();
            // 只有最终落地（stepRemain 归 0）才短暂停顿，中间步保持快速
            if (Math.abs(this.stepRemain) < 1) {
                await wait(0.35);
            }
            // 与存档代码一致：triggerCell 内部判断 stepRemain，中间步跳过非 instant prop
            await this.triggerCell();
        }
        if (!this.teleporting) {
            this.moving = false;
            this.face = 'normal';
        }
    }

    teleport(target: number) {
        this.teleportThread(target);
    }

    async teleportThread(target: number) {
        this.moving = true;
        this.teleporting = true;
        this.nextLocation = target;
        const cell = this.game.map.cells[target - 1];
        const sx = this.x, sy = this.y;
        const ex = cell.x + this.game.rng.rand(-.15, .15);
        const ey = cell.y + this.game.rng.rand(-.15, .15);
        const jumpDist = Math.hypot(ex - sx, ey - sy);
        const jumpHeight = Math.pow(jumpDist, .5) * 2;
        this.face = target > this.location ? 'forward' : 'backward';
        await wait(DICE_GROW);
        await tween(Math.pow(jumpDist, .6) / 10, 'linear', t => {
            this.x = lerp(sx, ex, t);
            this.y = lerp(sy, ey, t) + t * (t - 1) * jumpHeight;
        });
        this.location = target;
        [this.nextLocation, this.curDir] = this.game.getNext(this.location, this.curDir);
        this.moving = false;
        this.teleporting = false;
        this.face = 'normal';
        // 传送落地后短暂停顿，再触发落地格事件
        if (this.teleportDepth < 4) {
            await wait(0.35);
            await this.triggerCell();
        }
        await wait(.05);
    }

    async triggerCell() {
        const props = this.cell.propList;
        for (let idx = 0; idx < props.length; idx++) {
            const prop = props[idx];
            // 与存档代码一致：instant prop 每步都触发；非 instant prop 只在最终落地格（stepRemain===0）触发
            if (!prop.instant && this.stepRemain !== 0) continue;
            const args = prop.args.slice();
            let noTarget = false;
            for (let i = 0; i < args.length; i++) {
                const a = args[i];
                if (typeof a === 'string' && a.startsWith('@')) {
                    const found = await this.game.parsePlayer(this, a);
                    if (!found) noTarget = true;
                    args[i] = found;
                }
            }
            if (noTarget) {
                this.popText(LANG.play_noTarget);
            } else {
                // 医院/监狱：第一次到达住院/坐牢（停留，不传送出去），第二次到达才传送到出口
                if (prop.name === 'teleport') {
                    if (this.cell.traps.includes('hosp')) {
                        if (!this.hospitalized) {
                            this.hospitalized = true;
                            this.popText({ text: '住院!', x: 0.4 });
                            continue;
                        } else {
                            this.hospitalized = false;
                        }
                    }
                    if (this.cell.traps.includes('jail')) {
                        if (!this.jailed) {
                            this.jailed = true;
                            this.popText({ text: '坐牢!', x: 0.4 });
                            continue;
                        } else {
                            this.jailed = false;
                        }
                    }
                }
                if (prop.name === 'diceMod' || prop.name === 'exTurn' || prop.name === 'swap' || prop.name === 'exit') {
                    this.game.log([this, '触发了' + prop.name]);
                }
                await runProp(prop, this, args, this.game);
            }
        }
    }
}