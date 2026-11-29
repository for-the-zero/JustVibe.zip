import type { MapData, PlayerInfo } from './map';
import type { SkinFace } from './const';

// 局域网联机协议（C2S / S2C），全部走 WebSocket JSON。

export interface RoomInfo {
	roomId: string;
	name: string;
	port: number;
	players: number;
	maxPlayers: number;
	status: 'waiting' | 'playing' | 'finished';
}

export interface RoomState {
	roomId: string;
	host: PlayerInfo;
	players: PlayerInfo[];
	status: 'waiting' | 'playing' | 'finished';
	mapName: string;
	canStart: boolean;
}

export interface PlayerSync {
	id: number;
	name: string;
	skin: string;
	color: string;
	x: number;
	y: number;
	faceDir: number;
	face: SkinFace;
	location: number;
	moving: boolean;
	extraTurn: number;
	stepRemain: number;
	canBeSelected: boolean;
	dice: {
		value: number;
		animState: 'hide' | 'roll' | 'bounce' | 'fade';
		alpha: number;
		size: number;
		x: number;
		y: number;
	};
}

export interface GameSyncState {
	players: PlayerSync[];
	rd: { player: number; lock: boolean; step: boolean };
	result: { id: number; name: string; skin: string } | null;
	turnHint: string | null;
	selecting: boolean;
	popTexts: Array<{ text: string; x: number; y: number }>;
	hisLog: Array<{ parts: Array<{ text: string; color: string } > } >;
}

export type C2S =
	| { type: 'create'; room: { name: string; map: MapData }; player: PlayerInfo }
	| { type: 'join'; roomId: string; player: PlayerInfo }
	| { type: 'leave' }
	| { type: 'roll' }
	| { type: 'select'; playerId: number }
	| { type: 'start' }
	| { type: 'chat'; text: string };

export type S2C =
	| { type: 'roomList'; rooms: RoomInfo[] }
	| { type: 'discover'; rooms: RoomInfo[] }
	| { type: 'roomState'; state: RoomState }
	| { type: 'joined'; playerId: number; player: PlayerInfo; map: MapData }
	| { type: 'gameState'; state: GameSyncState }
	| { type: 'turn'; playerId: number; name: string }
	| { type: 'result'; winner: { id: number; name: string; skin: string } }
	| { type: 'over'; msg?: string }
	| { type: 'error'; msg: string };

export const DEFAULT_PORT = 8765;
export const MAX_PLAYERS = 6;

/** 客户端 WebSocket 封装：连到房主服务器，收发联机协议消息。 */
export class NetworkManager {
    ws: WebSocket | null = null;
    url = '';
    connected = false;
    hello: C2S | null = null;   // 连接成功后立即发送的首条消息（create/join）
    private onMessageCb: ((msg: S2C) => void) | null = null;
    private onConnectCb: (() => void) | null = null;
    private onCloseCb: (() => void) | null = null;

    onMessage(cb: (msg: S2C) => void) { this.onMessageCb = cb; }
    onConnect(cb: () => void) { this.onConnectCb = cb; }
    onClose(cb: () => void) { this.onCloseCb = cb; }

    connect(url: string, hello?: C2S) {
        this.disconnect();
        this.url = url;
        this.hello = hello ?? null;
        this.ws = new WebSocket(url);
        this.ws.binaryType = 'arraybuffer';
        this.ws.onopen = () => {
            this.connected = true;
            if (this.hello) { this.send(this.hello); this.hello = null; }
            this.onConnectCb?.();
        };
        this.ws.onmessage = (ev) => {
            const text = typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer);
            let msg: S2C;
            try { msg = JSON.parse(text) as S2C; } catch { return; }
            this.onMessageCb?.(msg);
        };
        this.ws.onclose = () => {
            this.connected = false;
            this.ws = null;
            this.onCloseCb?.();
        };
        this.ws.onerror = () => {
            this.connected = false;
        };
    }

    disconnect() {
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        this.connected = false;
    }

    send(msg: C2S) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
    }
}
