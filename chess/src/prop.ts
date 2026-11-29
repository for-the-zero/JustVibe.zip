import type { Game } from './game';
import type { Player } from './player';

export type Arg = string | number | Player | false;
export interface Prop {
    name: string;
    args: Arg[];
    instant: boolean;
}

export const TAG_PROPS = new Set(['label', 'trap', 'next', 'center', 'text']);
export const LOGGED_PROPS = new Set(['diceMod', 'exTurn', 'swap', 'exit']);

const flip = (d: string) => (d === 'next' ? 'prev' : 'next');

export function parseProp(data?: string): Prop[] {
    if (!data) return [];
    return data.split(' ').map(group => {
        const parts = group.split(',');
        let instant = false;
        if (parts[0][0] === '!') {
            instant = true;
            parts[0] = parts[0].slice(1);
        }
        const name = parts[0];
        const args: Arg[] = parts.slice(1);
        switch (name) {
            case 'move':
            case 'step':
                args[0] = Number(args[0]);
                break;
            case 'exTurn':
                args[0] = args[0] === undefined ? 1 : Number(args[0]);
                break;
            case 'diceMod':
                args[1] = Number(args[1]);
                break;
            case 'next':
                for (let i = 0; i < args.length; i++)
                    if (/^-?\d+$/.test(String(args[i]))) args[i] = Number(args[i]);
                break;
        }
        if (name === 'move' || name === 'teleport') args[1] = args[1] === undefined ? '@self' : String(args[1]);
        if (name === 'swap') args[1] = args[1] === undefined ? '@self' : String(args[1]);
        return { name, args, instant };
    });
}

export async function runProp(p: Prop, self: Player, a: Arg[], g: Game): Promise<void> {
    const P = self;
    switch (p.name) {
        case 'step': {
            const d = a[0] as number;
            P.popText({ text: '+' + d, x: 0.4 });
            if (P.stepRemain > 0) {
                P.stepRemain += d;
                P.face = 'forward';
            } else if (P.stepRemain < 0) {
                P.stepRemain -= d;
                P.face = 'backward';
            } else {
                P.stepRemain = P.curDir === 'next' ? d : -d;
                P.face = P.stepRemain > 0 ? 'forward' : 'backward';
            }
            // 玩家当前未在移动时，step 设置了剩余步数，需要主动发起行走
            if (P.stepRemain !== 0 && !P.moving) {
                P.move(P.stepRemain);
            }
            break;
        }
        case 'move': {
            const d = a[0] as number;
            const target = a[1] as Player;
            target.popText({ text: (d > 0 ? '+' : '') + d, x: 0.4 });
            // 与存档代码一致：直接调用 move()，已在移动中则只更新朝向（moveThread 读取新 stepRemain），
            // 未在移动中则启动新的 moveThread。
            target.move(d);
            break;
        }
        case 'teleport': {
            const t = a[1] as Player;
            t.popText({ text: '传送!' });
            await t.teleport(a[0] as number);
            break;
        }
        case 'stop':
            if (P.stepRemain > 0) {
                P.popText({ text: '停止!' });
                P.stepRemain = 0;
            }
            break;
        case 'reverse': {
            P.popText({ text: '反转!' });
            P.moveDir = flip(P.moveDir);
            P.curDir = flip(P.curDir);
            [P.nextLocation, P.curDir] = g.getNext(P.location, P.curDir);
            P.face = 'backward';
            break;
        }
        case 'diceMod': {
            const op = String(a[0]);
            const num = a[1] as number;
            P.popText({ text: '下次点数' + op + num });
            P.diceMod.push([op, num]);
            break;
        }
        case 'exTurn': {
            const c = a[0] as number;
            P.popText({ text: c > 0 ? '额外回合!' : '跳过回合!' });
            P.extraTurn += c;
            break;
        }
        case 'swap': {
            const q = a[0] as Player;
            [P.x, q.x] = [q.x, P.x];
            [P.y, q.y] = [q.y, P.y];
            [P.location, q.location] = [q.location, P.location];
            [P.moveDir, q.moveDir] = [q.moveDir, P.moveDir];
            [P.faceDir, q.faceDir] = [q.faceDir, P.faceDir];
            break;
        }
        case 'exit': {
            const t = a[0] as Player;
            t.popText({ text: '被救出!' });
            t.jailed = false; // 被救出后解除坐牢状态
            await t.teleport(a[1] as number);
            break;
        }
    }
}