/**
 * 局域网联机服务器（Bun）。
 *
 * 职责：
 *  - HTTP 静态文件服务（把前端游戏体发给同局域网内的浏览器）
 *  - WebSocket 游戏信令（创建/加入房间、掷骰、选人、状态同步）
 *  - UDP 局域网广播（房间发现，让客户端能看到房间列表）
 *  - 无头 Game 实例（房主服务器 authoritative，跑完整游戏逻辑，不渲染）
 *  - 多端口（--port / PORT 环境变量，默认 8765）
 *
 * 启动：
 *   bun run src/server.ts                # 开发，默认端口 8765
 *   bun run src/server.ts --port 8766    # 指定端口（多端口共存于局域网）
 *   编译后：rero-chess.exe [--port 8765]
 */

import { join, dirname } from 'path';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { networkInterfaces } from 'os';
import { execSync } from 'child_process';
import { updateAnim } from './anim';
import { Game } from './game';
import type { Game as GameType } from './game';
import type { MapData, PlayerInfo } from './map';
import type {
	C2S,
	S2C,
	RoomInfo,
	RoomState,
	GameSyncState,
} from './net';
import { DEFAULT_PORT, MAX_PLAYERS } from './net';
import { serializeGame } from './sync';
import { STATIC_BUNDLE } from './__static_bundle__';

const PORT = Number(process.env.PORT || process.argv.find((a) => a.startsWith('--port='))?.split('=')[1] || DEFAULT_PORT);
function resolveStaticDir(): string {
	if (process.env.STATIC_DIR) return process.env.STATIC_DIR;
	// 编译后的 exe 与静态文件同目录（dist/rero-chess.exe + dist/index.html）
	const exeDir = dirname(process.execPath);
	if (existsSync(join(exeDir, 'index.html'))) return exeDir;
	// 开发模式：bun run src/server.ts，cwd 为项目根目录，静态文件在 dist/
	const devDir = join(process.cwd(), 'dist');
	if (existsSync(join(devDir, 'index.html'))) return devDir;
	// exe 独立运行（exe 目录无 index.html，dev 目录也没有）：解压内嵌 bundle 到临时目录
	const tmpDir = join(process.env.TEMP || process.env.TMP || '/tmp', 'rero-chess-static');
	mkdirSync(tmpDir, { recursive: true });
	for (const [rel, b64] of Object.entries(STATIC_BUNDLE)) {
		const out = join(tmpDir, rel);
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(out, Buffer.from(b64, 'base64'));
	}
	console.log(`[rero-chess] 已从内嵌 bundle 解压 ${Object.keys(STATIC_BUNDLE).length} 个静态文件到 ${tmpDir}`);
	return tmpDir;
}
const STATIC_DIR = resolveStaticDir();
console.log(`[rero-chess] STATIC_DIR=${STATIC_DIR}`);

const MIME: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'application/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.svg': 'image/svg+xml',
	'.ogg': 'audio/ogg',
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.ttf': 'font/ttf',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.json': 'application/json',
	'.luaon': 'application/octet-stream',
};

interface RoomPlayer {
	ws: any;
	info: PlayerInfo;
}

interface Room {
	roomId: string;
	name: string;
	port: number;
	game: GameType;
	map: MapData;
	maxPlayers: number;
	players: Map<number, RoomPlayer>;
	host: any | null;
	status: 'waiting' | 'playing' | 'finished';
	createdAt: number;
}

const rooms = new Map<string, Room>();
// 客户端 WebSocket -> 房间号 / 玩家 id
const wsRoom = new WeakMap<any, string>();
const wsPlayerId = new WeakMap<any, number>();

// UDP 局域网发现：房主广播自己的房间，客户端收听后供前端 /api/discover 查询
// (Bun 1.3.x on Windows 不暴露 Bun.UDPSocket；不存在时发现功能不可用，回退为手动输入 IP:PORT)
const discovered: RoomInfo[] = [];
let udpSock: any = null;

function startDiscovery() {
	try {
		udpSock = new (Bun as any).UDPSocket({
			message: (msg: any) => {
				try {
					const data = JSON.parse(new TextDecoder().decode(msg)) as {
						type: 'lan-room';
						room: Pick<RoomInfo, 'roomId' | 'name' | 'port' | 'players' | 'maxPlayers' | 'status'>;
					};
					if (data.type !== 'lan-room') return;
					const idx = discovered.findIndex((r) => r.roomId === data.room.roomId);
					const info: RoomInfo = { ...data.room, status: data.room.status };
					if (idx >= 0) discovered[idx] = info;
					else discovered.push(info);
				} catch {
					// ignore malformed
				}
			},
		});
		udpSock.bind(0); // 监听任意本地端口
		udpSock.broadcast = true;
	} catch {
		// UDP 不可用时不影响联机（可手动输入 IP:PORT）
	}
}

function broadcastDiscovery(room: Room) {
	if (!udpSock) return;
	const payload = JSON.stringify({
		type: 'lan-room',
		room: {
			roomId: room.roomId,
			name: room.name,
			port: room.port,
			players: room.players.size,
			maxPlayers: room.maxPlayers,
			status: room.status,
		},
	});
	try {
		udpSock.send(payload, '255.255.255.255', PORT);
	} catch {
		// broadcast 可能在部分网络失败，忽略
	}
}

function createRoomId() {
	return Math.random().toString(36).slice(2, 10);
}

function roomInfo(r: Room): RoomInfo {
	return {
		roomId: r.roomId,
		name: r.name,
		port: r.port,
		players: r.players.size,
		maxPlayers: r.maxPlayers,
		status: r.status,
	};
}

function roomState(r: Room): RoomState {
	const host = r.host ? [...r.players.values()].find((p) => p.ws === r.host)?.info : null;
	return {
		roomId: r.roomId,
		host: host ?? { name: '', skin: '', color: '' },
		players: [...r.players.values()].map((p) => p.info),
		status: r.status,
		mapName: r.name,
		canStart: r.status === 'waiting' && r.players.size >= 2 && r.players.size <= r.maxPlayers,
	};
}

function broadcastRoom(r: Room) {
	const msg: S2C = { type: 'roomState', state: roomState(r) };
	for (const { ws } of r.players.values()) {
		if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
	}
	broadcastDiscovery(r);
}

function broadcastGameState(r: Room) {
	const state: GameSyncState = serializeGame(r.game);
	(state as GameSyncState).turnHint = r.game.players[r.game.rd.player - 1]?.name ?? null;
	const msg: S2C = { type: 'gameState', state };
	for (const { ws } of r.players.values()) {
		send(ws, msg);
	}
}

function send(ws: any, msg: S2C) {
	try { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); } catch { /* 已断开，忽略 */ }
}

function removePlayer(r: Room, ws: any) {
	const id = wsPlayerId.get(ws);
	if (id === undefined) return;
	r.players.delete(id);
	wsRoom.delete(ws);
	wsPlayerId.delete(ws);
	// 对局中有人离开：游戏继续，掉线玩家的回合由服务器自动代掷
	if (r.status === 'playing') {
		const gone = r.map.playerData[id - 1]?.name ?? '玩家';
		if (r.players.size <= 1) {
			// 只剩一人：对局无法继续，解散并让最后一人自动退出
			for (const { ws: w } of r.players.values()) {
				send(w, { type: 'error', msg: `${gone} 离开了房间，人数不足，对局解散` });
				send(w, { type: 'over', msg: '对局解散，自动退出' });
			}
			rooms.delete(r.roomId);
			return;
		}
		// 掉线玩家正在选人：自动指定，避免 parsePlayer 永久等待卡死
		const g = r.game;
		if (g.selectedPlayer === false && g.rd.player === id) {
			const cands = g.players.filter(q => q.canBeSelected);
			if (cands.length) g.selectedPlayer = cands[Math.floor(Math.random() * cands.length)];
		}
		// 从游戏中移除掉线玩家的棋子，并调整 rd.player 到有效范围
		const gIdx = g.players.findIndex(p => p.id === id);
		if (gIdx >= 0) {
			g.players.splice(gIdx, 1);
			while (g.rd.player > g.players.length) {
				g.rd.player = ((g.rd.player - 2) % g.players.length) + 1;
			}
		}
		for (const { ws: w } of r.players.values()) {
			send(w, { type: 'error', msg: `${gone} 离开了房间，游戏继续` });
		}
		broadcastGameState(r);
		broadcastRoom(r);
		return;
	}
	if (r.host === ws) r.host = null;
	// 等待室阶段只剩一人：无法开始游戏，解散并让最后一人自动退出
	if (r.players.size <= 1) {
		const gone = r.map.playerData[id - 1]?.name ?? '玩家';
		for (const { ws: w } of r.players.values()) {
			send(w, { type: 'error', msg: `${gone} 离开了房间，人数不足，对局解散` });
			send(w, { type: 'over', msg: '对局解散，自动退出' });
		}
		rooms.delete(r.roomId);
		return;
	}
	// 房主断开，把第一个玩家提为房主
	if (r.host === null && r.players.size > 0) {
		const first = r.players.values().next().value;
		if (first) r.host = first.ws;
	}
	broadcastRoom(r);
}

function setupGameCallbacks(r: Room) {
	const g = r.game;
	g.onTurnChange = (p) => {
		send(r.host!, { type: 'turn', playerId: p.id, name: p.name });
		for (const { ws } of r.players.values()) {
			if (ws.readyState === WebSocket.OPEN && ws !== r.host)
				ws.send(JSON.stringify({ type: 'turn', playerId: p.id, name: p.name }));
		}
		broadcastGameState(r);
		// 掉线玩家的回合：自动代掷，避免卡死
		if (!r.players.has(p.id)) {
			setTimeout(() => {
				if (rooms.get(r.roomId) === r && r.status === 'playing' && !r.players.has(p.id) &&
					g.waitingForRoll && g.rd.player === p.id) g.resolveRoll();
			}, 1000);
		}
	};
	// 掉线玩家需要选目标道具时自动随机选人
	g.onSelectMode = (on) => {
		if (on && r.status === 'playing' && !r.players.has(g.rd.player)) {
			const cands = g.players.filter(q => q.canBeSelected);
			if (cands.length) g.selectedPlayer = cands[Math.floor(Math.random() * cands.length)];
		}
	};
	g.onWin = (winner) => {
		// 有玩家到达终点：广播庆祝，对局继续（全员到齐后统一结束）
		const msg: S2C = {
			type: 'result',
			winner: { id: winner.id, name: winner.name, skin: winner.skin },
		};
		for (const { ws } of r.players.values()) {
			if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
		}
		// 全员到齐：对局结束，每个人自动退出
		if (r.game.winners.length >= r.game.players.length) {
			r.status = 'finished';
			for (const { ws } of r.players.values()) {
				if (ws.readyState === WebSocket.OPEN)
					ws.send(JSON.stringify({ type: 'over', msg: '所有玩家到达终点' } satisfies S2C));
			}
			rooms.delete(r.roomId);
		}
	};
}

function startRoomGame(r: Room) {
	r.game.multiplayer = true;
	setupGameCallbacks(r);
	// 以房间实际玩家建局（顺序即玩家 id），否则地图自带 playerData
	// （房主随机地图只有房主一人）会导致回合错乱—— multiplayer 从未生效
	r.game.build(r.map, undefined, [...r.players.values()].map((p) => p.info));
	r.status = 'playing';
	broadcastRoom(r);
	broadcastGameState(r);
	r.game.startRound(); // 服务器驱动：roundThread 会循环推进所有回合
}

// 游戏主循环：推进 tween/动画，并广播状态
let last = performance.now();
function tick() {
	const now = performance.now();
	const dt = Math.min(0.05, (now - last) / 1000);
	last = now;
	updateAnim(dt);
	for (const r of rooms.values()) {
		r.game.update(dt);
		if (r.status === 'playing') broadcastGameState(r);
	}
}
setInterval(tick, 16);

// ---------------------------------------------------------------- Bun 服务器

const server = Bun.serve({
	port: PORT,
	hostname: '0.0.0.0', // 明确监听所有网卡，手机/局域网设备才能连上（Windows 默认可能只收 localhost 请求）
	development: false,
	async fetch(req: any, server: any) {
		const url = new URL(req.url);

		// bun 1.4.x：WebSocket 升级需在 fetch 中显式调用 server.upgrade(req)，
		// 否则请求会被当作普通 HTTP 处理（返回 200 而非 101，导致客户端 WebSocket 连接失败）
		if (req.headers.get('upgrade') === 'websocket') {
			server.upgrade(req);
			return;
		}

		// API：房间列表（该服务器上的房间）
		if (url.pathname === '/api/rooms') {
			return new Response(JSON.stringify({ rooms: [...rooms.values()].map(roomInfo) }), {
				headers: { 'content-type': 'application/json' },
			});
		}
		// API：局域网发现（本机收听到的 UDP 广播房间）
		if (url.pathname === '/api/discover') {
			return new Response(JSON.stringify({ rooms: [...discovered] }), {
				headers: { 'content-type': 'application/json' },
			});
		}

		// url.pathname 已被浏览器 URL 编码（如中文文件夹名），需解码后再映射到文件系统，
		// 否则中文路径资源找不到并误触 SPA 兜底返回 index.html，导致图片解码失败
		const decodedPath = decodeURIComponent(url.pathname);
		const filePath = decodedPath === '/' || decodedPath === ''
			? join(STATIC_DIR, 'index.html')
			: join(STATIC_DIR, decodedPath);
		const file = Bun.file(filePath);
		if (await file.exists()) {
			const ext = filePath.slice(filePath.lastIndexOf('.'));
			return new Response(file.stream(), { headers: { 'content-type': MIME[ext] || 'application/octet-stream' } });
		}
		// SPA 兜底：前端是单页应用，找不到文件就返回 index.html（让前端路由自行处理）
		const idx = Bun.file(join(STATIC_DIR, 'index.html'));
		if (await idx.exists()) {
			return new Response(idx.stream(), { headers: { 'content-type': MIME['.html'] } });
		}
		return new Response('Not found', { status: 404 });
	},
	websocket: {
		open() {
			// nop
		},
		message(ws: any, data: any) {
			let msg: C2S;
			try {
				msg = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)) as C2S;
			} catch {
				send(ws, { type: 'error', msg: '非法消息' });
				return;
			}

			try {
			switch (msg.type) {
				case 'create': {
					const roomId = createRoomId();
					const room: Room = {
						roomId,
						name: msg.room.name,
						port: PORT,
						game: new Game(),
						map: msg.room.map,
						maxPlayers: MAX_PLAYERS,
						players: new Map(),
						host: null,
						status: 'waiting',
						createdAt: Date.now(),
					};
					rooms.set(roomId, room);

					const playerId = 1;
					room.players.set(playerId, { ws, info: msg.player });
					wsRoom.set(ws, roomId);
					wsPlayerId.set(ws, playerId);
					room.host = ws;
					send(ws, { type: 'joined', playerId, player: msg.player, map: room.map });
					broadcastRoom(room);
					break;
				}
				case 'join': {
					const room = rooms.get(msg.roomId);
					if (!room) {
						send(ws, { type: 'error', msg: '房间不存在' });
						return;
					}
					if (room.status !== 'waiting') {
						send(ws, { type: 'error', msg: '游戏已开始，无法加入' });
						return;
					}
					if (room.players.size >= room.maxPlayers) {
						send(ws, { type: 'error', msg: '房间已满' });
						return;
					}
					// 防止角色重复：皮肤名 = 角色名，已被占用则拒绝
					const used = new Set([...room.players.values()].map((p) => p.info.skin));
					if (used.has(msg.player.skin)) {
						send(ws, { type: 'error', msg: '该角色已被其他玩家选用' });
						return;
					}
					const playerId = [...room.players.keys()].length + 1;
					room.players.set(playerId, { ws, info: msg.player });
					wsRoom.set(ws, msg.roomId);
					wsPlayerId.set(ws, playerId);
					send(ws, { type: 'joined', playerId, player: msg.player, map: room.map });
					broadcastRoom(room);
					break;
				}
				case 'leave': {
					const roomId = wsRoom.get(ws);
					if (roomId) {
						const room = rooms.get(roomId);
						if (room) removePlayer(room, ws);
					}
					break;
				}
				case 'roll': {
					const roomId = wsRoom.get(ws);
					if (!roomId) break;
					const room = rooms.get(roomId);
					if (!room || room.status !== 'playing') break;
					const g = room.game;
					const pid = wsPlayerId.get(ws);
					if (pid === undefined || !g.multiplayer || !g.waitingForRoll || g.rd.player !== pid) break;
					g.resolveRoll();
					break;
				}
				case 'select': {
					const roomId = wsRoom.get(ws);
					if (!roomId) break;
					const room = rooms.get(roomId);
					if (!room || room.status !== 'playing') break;
					const g = room.game;
					const pid = wsPlayerId.get(ws);
					// 仅当前行动玩家可在选人阶段指定目标
					if (pid === undefined || pid !== g.rd.player || g.selectedPlayer !== false) break;
					const target = g.players.find(p => p.id === msg.playerId);
					if (target?.canBeSelected) g.selectedPlayer = target;
					break;
				}
				case 'start': {
					const roomId = wsRoom.get(ws);
					if (!roomId) break;
					const room = rooms.get(roomId);
					if (!room) break;
					if (ws !== room.host) {
						send(ws, { type: 'error', msg: '只有房主可以开始游戏' });
						return;
					}
					if (room.status !== 'waiting') break;
					if (room.players.size < 2) {
						send(ws, { type: 'error', msg: '至少需要 2 人才能开始' });
						return;
					}
					startRoomGame(room);
					break;
				}
				case 'chat': {
					// 预留聊天，目前不广播，避免越界
					break;
				}
			}
			} catch (err) {
				// 畸形地图/非法状态不能把整个服务器进程干掉
				console.error('[rero-chess] 消息处理异常:', err);
				send(ws, { type: 'error', msg: '服务器内部错误，请重试' });
			}
		},
		close(ws) {
			try {
				const roomId = wsRoom.get(ws);
				if (roomId) {
					const room = rooms.get(roomId);
					if (room) removePlayer(room, ws);
				}
			} catch (err) {
				console.error('[rero-chess] 断开处理异常:', err);
			}
		},
	},
});

console.log(`[rero-chess] 联机服务器运行：http://localhost:${PORT}  ws://localhost:${PORT}`);
console.log(`[rero-chess] 静态目录：${STATIC_DIR}`);

// Windows 防火墙会拦掉其它设备的入站连接（ERR_CONNECTION_REFUSED），
// 第一次运行时请求用户允许；非管理员则静默失败并提示手动放行。
try {
	execSync(`netsh advfirewall firewall add rule name="rero-chess" dir=in action=allow protocol=TCP localport=${PORT}`,
		{ stdio: 'ignore' });
	console.log(`[rero-chess] 已添加防火墙入站规则（TCP ${PORT}）`);
} catch {
	console.log(`[rero-chess] 提示：如其它设备无法连接，请以管理员身份放行 TCP ${PORT} 入站`);
}

for (const list of Object.values(networkInterfaces())) {
	if (!list) continue;
	for (const ni of list)
		if (ni.family === 'IPv4' && !ni.internal) console.log(`[rero-chess] 本机地址：${ni.address}:${PORT}`);
}

// 定期广播本机房间到局域网（房主发现）
setInterval(() => {
	if (!udpSock) return;
	for (const r of rooms.values()) {
		if (r.status === 'waiting') broadcastDiscovery(r);
	}
}, 3000);

startDiscovery();

export { server, PORT, STATIC_DIR, DEFAULT_PORT, MAX_PLAYERS };
