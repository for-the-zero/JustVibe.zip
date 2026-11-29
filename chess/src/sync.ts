import type { Game } from './game';
import type { Player } from './player';
import type { GameSyncState, PlayerSync } from './net';

/** 服务器端：把 Game 的可同步子集序列化，广播给所有客户端。 */
export function serializeGame(game: Game): GameSyncState {
	return {
		players: game.players.map(serializePlayer),
		rd: { player: game.rd.player, lock: game.rd.lock, step: game.rd.step },
		result: game.result
			? { id: game.result.id, name: game.result.name, skin: game.result.skin }
			: null,
		turnHint: null,
		selecting: game.selectedPlayer === false,
		popTexts: game.popTexts.map((pt) => ({ text: pt.text, x: pt.x, y: pt.y })),
		hisLog: game.hisLog,
	};
}

function serializePlayer(p: Player): PlayerSync {
	return {
		id: p.id,
		name: p.name,
		skin: p.skin,
		color: p.color,
		x: p.x,
		y: p.y,
		faceDir: p.faceDir,
		face: p.face,
		location: p.location,
		moving: p.moving,
		extraTurn: p.extraTurn,
		stepRemain: p.stepRemain,
		canBeSelected: p.canBeSelected,
		dice: {
			value: p.dice.value,
			animState: p.dice.animState,
			alpha: p.dice.alpha,
			size: p.dice.size,
			x: p.dice.x,
			y: p.dice.y,
		},
	};
}

/** 客户端端：把服务器广播的状态贴回本地 Game，仅用于渲染，不再执行本地逻辑。 */
export function applySyncState(game: Game, state: GameSyncState): number[] {
	// 按 id 匹配服务器玩家，移除已离线的本地玩家（避免索引错位）
	// 返回被移除的玩家 id，供调用方清理渲染资源（棋子 sprite、名字标签等），
	// 否则离线玩家的名字会悬浮在界面上。
	const removed: number[] = [];
	const serverById = new Map(state.players.map(s => [s.id, s]));
	for (let i = game.players.length - 1; i >= 0; i--) {
		if (!serverById.has(game.players[i].id)) {
			removed.push(game.players[i].id);
			game.players.splice(i, 1);
		}
	}
	game.players.forEach(p => {
		const s = serverById.get(p.id)!;
		p.x = s.x;
		p.y = s.y;
		p.location = s.location;
		p.faceDir = s.faceDir;
		p.face = s.face;
		p.moving = s.moving;
		p.extraTurn = s.extraTurn;
		p.stepRemain = s.stepRemain;
		p.canBeSelected = s.canBeSelected;
		p.dice.value = s.dice.value;
		p.dice.animState = s.dice.animState;
		p.dice.alpha = s.dice.alpha;
		p.dice.size = s.dice.size;
		p.dice.x = s.dice.x;
		p.dice.y = s.dice.y;
	});
	game.rd.player = state.rd.player;
	game.rd.lock = state.rd.lock;
	game.rd.step = state.rd.step;
	game.selectedPlayer = state.selecting ? false : undefined;
	game.result = state.result
		? ({ id: state.result.id, name: state.result.name, skin: state.result.skin } as unknown as Player)
		: false;
	// 保留已有 popText 的动画进度，避免每次同步重置导致文字不消失/不飘动
	const prev = game.popTexts;
	game.popTexts = state.popTexts.map((pt, i) => {
		const old = prev[i];
		if (old && old.text === pt.text && old.x === pt.x && old.y === pt.y) return old;
		return { text: pt.text, x: pt.x, y: pt.y, k: 0.008, duration: 2, t: 0 };
	});
	game.hisLog = state.hisLog;
	game.sortPlayerLayer();
	return removed;
}

export type { GameSyncState, PlayerSync };
