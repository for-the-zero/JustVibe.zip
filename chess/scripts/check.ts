import assert from 'node:assert/strict';
import mapData from '../public/assets/map/lue_first.json' with { type: 'json' };
import { buildMap } from '../src/map';
import { generateMap } from '../src/genmap';
import { RNG } from '../src/math';
import { Game } from '../src/game';
import { Player } from '../src/player';

// ---------- map graph ----------
const map = buildMap(mapData as never, new RNG(1));

assert.equal(map.cells.length, 89, 'cell count');
assert.equal(map.players.length, 2);
for (const label of ['起点', '终点', '监狱', '医院', '监狱出口', '医院出口'])
    assert.ok(map.byLabel[label], `label ${label} resolved`);
assert.equal(map.byLabel['起点'].id, 1);
assert.equal(map.byLabel['终点'].propList.filter(p => p.name === 'win').length, 1, 'win prop at 终点');

const teleport = map.cells[1].propList.find(p => p.name === 'teleport')!;
assert.equal(teleport.args[0], map.byLabel['终点'].id, 'cell 2 teleports to 终点');

for (let id = 72; id <= 81; id++) assert.equal(map.cells[id - 1].traps[0], 'jail', `cell ${id} jail`);
for (let id = 82; id <= 89; id++) assert.equal(map.cells[id - 1].traps[0], 'hosp', `cell ${id} hosp`);
assert.deepEqual(map.cells[71 - 1].traps, [], 'main path has no traps');
assert.equal(map.cells[80].next[0], 72, 'jail loop closes back to entrance');
assert.equal(map.cells[88].next[0], 82, 'hospital loop closes back to entrance');

// main path is a walkable chain via auto-next
for (let id = 1; id < 71; id++) assert.ok(map.cells[id - 1].next.includes(id + 1), `auto-next ${id}->${id + 1}`);
// last cell has no forward link, getNext flips direction
assert.deepEqual(map.cells[70].next, [], '终点 has no next');

// ---------- generated maps ----------
for (let seed = 1; seed <= 30; seed++) {
    const data = generateMap(new RNG(seed), mapData.playerData as never);
    const g = buildMap(data as never, new RNG(seed));
    assert.ok(g.cells.length >= 42, `gen ${seed}: ${g.cells.length} cells`);
    assert.equal(g.cells[0].label, '起点', `gen ${seed}: start label`);
    assert.equal(g.cells[g.cells.length - 1].propList.filter(p => p.name === 'win').length, 1, `gen ${seed}: win`);
    for (let i = 0; i < g.cells.length; i++) {
        for (let j = i + 1; j < g.cells.length; j++) {
            const a = g.cells[i], b = g.cells[j];
            assert.ok(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) >= 1, `gen ${seed}: cells ${i + 1}/${j + 1} overlap`);
        }
        if (i < g.cells.length - 1)
            assert.ok(g.cells[i].next.includes(i + 2), `gen ${seed}: no link ${i + 1}->${i + 2}`);
    }
    let chains = 0, jumps = 0;
    for (const c of g.cells) for (const p of c.propList) {
        if (p.name === 'chain') chains++;
        if (p.name === 'teleport' && typeof p.args[0] === 'number') jumps++;
    }
    assert.ok(chains >= 1, `gen ${seed}: no chain anchors`);
    assert.ok(jumps >= 1, `gen ${seed}: no teleport penalties`);
}

// ---------- full game simulation ----------
async function simulate(data: unknown, seed: number, maxSeconds: number) {
    const game = new Game();
    game.build(data as never, seed);
    assert.equal(game.players.length, 2);
    assert.equal(game.players[0].location, 1);
    let winner: Player | undefined;
    game.onWin = p => {
        winner = p;
    };
    const DT = 1 / 60;
    let simTime = 0;
    for (let frame = 0; frame < 60 * maxSeconds && !winner; frame++) {
        if (game.selectedPlayer === false) {
            const target = game.players.find(p => p.canBeSelected);
            assert.ok(target, 'something selectable');
            game.selectedPlayer = target;
        }
        if (game.rd.player && !game.rd.step && game.players.some(p => p.moving)) game.step();
        if (!game.result && !game.rd.lock && !game.players.some(p => p.moving)) game.startRound();
        game.bgTime = simTime;
        game.update(DT);
        simTime += DT;
        await Promise.resolve();
    }
    return { game, winner, simTime };
}

const base = await simulate(mapData, 20261017, 1500);
assert.ok(base.winner, `game finished within ${Math.round(base.simTime)}s (history ${base.game.hisLog.length} entries)`);
assert.equal(base.game.map.cells.length, 89, 'cell count');
assert.equal(base.game.map.cells[base.winner!.location - 1].propList.some(p => p.name === 'win'), true, 'winner stands on 终点');

// a generated board must also terminate (chains can't deadlock)
const gen = await simulate(generateMap(new RNG(777), mapData.playerData as never), 424242, 6000);
assert.ok(gen.winner, `generated game finished within ${Math.round(gen.simTime)}s (history ${gen.game.hisLog.length} entries)`);

console.log(`ok: ${base.winner!.name} wins default at cell ${base.winner!.location} after ${Math.round(base.simTime)}s, ` +
    `${base.game.hisLog.length} log entries; ${gen.winner!.name} wins generated after ${Math.round(gen.simTime)}s`);