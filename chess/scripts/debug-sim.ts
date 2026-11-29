import assert from 'node:assert/strict';
import mapData from '../public/assets/map/lue_first.json' with { type: 'json' };
import { buildMap } from '../src/map';
import { RNG } from '../src/math';
import { Game } from '../src/game';
import { Player } from '../src/player';

// Patch triggerCell to log move/step prop decisions
const origTriggerCell = Player.prototype.triggerCell;
Player.prototype.triggerCell = async function (this: Player) {
    const props = this.cell.propList;
    for (let idx = 0; idx < props.length; idx++) {
        const prop = props[idx];
        if (prop.name === 'move' || prop.name === 'step') {
            const wouldSkip = !prop.instant && this.stepRemain !== 0;
            if (wouldSkip) {
                console.log(`  [SKIP] P${this.id} cell ${this.location} ${prop.name}(${prop.args.join(',')}) stepRemain=${this.stepRemain}`);
            } else {
                console.log(`  [FIRE] P${this.id} cell ${this.location} ${prop.name}(${prop.args.join(',')}) stepRemain=${this.stepRemain}`);
            }
        }
    }
    return origTriggerCell.call(this);
};

async function simulate(data: unknown, seed: number, maxFrames: number) {
    const game = new Game();
    game.build(data as never, seed);

    let turn = 0;
    const origLog = game.log.bind(game);
    game.log = function (parts: (Player | string)[]) {
        const text = parts.map(p => typeof p === 'string' ? p : p.name).join('');
        origLog(parts);
        if (text.includes('骰子')) turn++;
    };

    const DT = 1 / 60;
    let simTime = 0;

    for (let frame = 0; frame < maxFrames; frame++) {
        if (game.result) break;
        if (game.selectedPlayer === false) {
            const target = game.players.find(p => p.canBeSelected);
            if (target) game.selectedPlayer = target;
        }
        if (game.rd.player && !game.rd.step && game.players.some(p => p.moving)) game.step();
        if (!game.result && !game.rd.lock && !game.players.some(p => p.moving)) game.startRound();
        game.bgTime = simTime;
        game.update(DT);
        simTime += DT;
        for (let i = 0; i < 64; i++) await Promise.resolve();

        // Diagnostic every 5 seconds
        if (frame % 300 === 0 && frame > 0) {
            const st = game.players.map(p => `P${p.id}:loc=${p.location},mv=${p.moving},sr=${p.stepRemain},dice=${p.dice.animState}`).join(' ');
            console.log(`t=${(frame * DT).toFixed(0)}s lock=${game.rd.lock} rd.player=${game.rd.player} ${st}`);
        }
    }

    const status = game.result ? `WIN P${game.result.id}@${game.result.location}` : 'STUCK';
    console.log(`\n${simTime.toFixed(0)}s: ${status}, T${turn}, ${game.hisLog.length} logs`);
}

await simulate(mapData, 20261017, 60 * 120);
