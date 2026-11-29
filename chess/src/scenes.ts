import { C, DESIGN_H, DESIGN_W, LANG, UIQ, type Rect, SKIN_NAMES, PLAYER_COLORS, type SkinName } from './const';
import { generateMap } from './genmap';
import { clamp, RNG, sign } from './math';
import type { Game } from './game';
import type { MapData, PlayerInfo } from './map';
import type { Ui } from './ui';
import type { Renderer } from './render';
import type { Player } from './player';
import { UILayer } from './ui-layer';
import { NetworkManager, type GameSyncState, type RoomInfo, type RoomState, DEFAULT_PORT } from './net';
import { applySyncState } from './sync';

export interface Ctx {
    game: Game;
    ui: Ui;
    renderer: Renderer;
    uiRoot: HTMLElement;
    canvas: HTMLCanvasElement;
    defaultMap: MapData;
    net: NetworkManager;
    toDesign(cx: number, cy: number): [number, number];
    toast(msg: string, sec?: number): void;
    setBgm(mode: 'menu' | 'play'): void;
    newGame(map?: MapData, playerData?: PlayerInfo[]): void;
}

type SceneName = 'title' | 'charSelect' | 'play' | 'end' | 'quit';

function el(cls: string, css: string, text?: string) {
    const e = document.createElement('div');
    e.className = cls;
    e.style.cssText = css;
    if (text !== undefined) e.textContent = text;
    return e;
}

function button(ctx: Ctx, cx: number, cy: number, w: number, h: number, text: string,
    font: number, color: string, fill: string, frame: string, onClick: () => void,
    container: HTMLElement = ctx.uiRoot) {
    const b = el('btn', `left:${cx - w / 2}px;top:${cy - h / 2}px;width:${w}px;height:${h}px;` +
        `font-size:${font}px;background:${fill};border-color:${frame};color:${color}`, text);
    b.addEventListener('pointerdown', e => { e.stopPropagation(); onClick(); });
    container.appendChild(b);
    return b;
}

// ---- 流式 UI 布局管理器（flex 页面）：元素自动水平居中，不再手写绝对坐标；
// 页面高于视口时自动滚动，保证“返回”等末尾按钮始终可见。旧式 button() 绝对定位仅保留给游戏内 HUD。

/** 流式页面容器：纵向 flex 列，整体水平居中，末尾追加元素。 */
function fpage(title: string, parent: HTMLElement): HTMLElement {
    parent.textContent = '';
    const page = el('', 'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;' +
        `gap:12px;padding:26px 24px 30px;overflow-y:auto;color:#101010`, '');
    if (title) page.appendChild(el('', 'font-size:44px;text-align:center;flex:none', title));
    parent.appendChild(page);
    return page;
}

/** 流式按钮（.fbtn）：样式与 .btn 一致，但参与 flex 流式布局；不传宽度则由内容撑开。 */
function fbutton(h: number, text: string, font: number, fill: string, frame: string,
    onClick: () => void, container: HTMLElement, w?: number) {
    const b = el('fbtn', `height:${h}px;font-size:${font}px;background:${fill};border-color:${frame};color:#101010` +
        (w ? `;width:${w}px` : ';padding:0 30px'), text);
    b.addEventListener('pointerdown', e => { e.stopPropagation(); onClick(); });
    container.appendChild(b);
    return b;
}

/** 一行：可选标签 + 后续 appendChild 的控件，行内水平排列。 */
function frow(page: HTMLElement, label?: string, fontSize = 26): HTMLElement {
    const row = el('', 'display:flex;align-items:center;gap:12px;flex:none;' +
        `color:#101010;font-size:${fontSize}px`, label);
    page.appendChild(row);
    return row;
}

/** 流式输入框。 */
function finp(type: string, value: string, width = 300): HTMLInputElement {
    const i = document.createElement('input');
    i.type = type; i.value = value;
    i.style.cssText = `width:${width}px;font-size:24px;padding:2px 8px;height:36px;` +
        'background:rgba(255,255,255,.9);border:2px solid #DBDBDB;border-radius:6px;font-family:inherit';
    return i;
}

// ui.png atlas crop, scaled from 128px source to `size` px
function icon(src: string, q: Rect, size: number): HTMLElement {
    const f = size / 128;
    const e = el('', `width:${size}px;height:${size}px;background-image:url(${src});` +
        `background-size:${1536 * f}px ${1536 * f}px;` +
        `background-position:${-q[0] * f}px ${-q[1] * f}px;background-repeat:no-repeat`, undefined);
    return e;
}

// ui.png fumo plushie frames (original title-screen decoration)
const FUMO = {
    normal: [128, 0, 128, 128] as Rect,
    squashed: [128, 128, 128, 128] as Rect,
    dead: [128, 256, 128, 128] as Rect,
    rip: [0, 1, 2, 3, 4, 5].map(i => [128, 384 + 64 * i, 128, 64] as Rect),
    ghost: [128, 768, 64, 64] as Rect,
};

export class Scenes {
    name: SceneName = 'title';
    private anim = 1;
    private from: 'title' | 'play' = 'title';
    private drag: { x: number, y: number, moved: number } | null = null;
    // 两指触屏缩放：记录两个手指标识符与上一帧的手指间距，用于等效滚轮缩放
    private pinch: { id1: number; id2: number; dist: number } | null = null;
    private fumoDmg = 0;
    private slideNodes: [HTMLElement, number][] = [];

    // UI 层：页面层（标题/选图/选角色互斥），覆盖层（结束/退出/选择玩家对话框叠在游戏页之上）
    private uiLayer: UILayer;
    private pageLayer: HTMLElement;
    private overlayLayer: HTMLElement;
    // “指定玩家”选择对话框（在 overlay 上弹出，点玩家名完成指定）
    private selectPlayerBox: HTMLElement | null = null;
    // 游戏中左上角的退出按钮直接挂在 uiRoot 上，离开游戏页时需移除，避免残留到标题页
    private playQuit: HTMLElement | null = null;
    // 局域网联机状态
    lanMode = false;                    // 是否处于联机游戏中
    myPlayerId: number | null = null;   // 自己在房间里的玩家 id
    myTurn = false;                     // 是否自己行动
    private lanMap: MapData | null = null;        // 房间地图（创建/加入后获得）
    private lanPlayers: PlayerInfo[] = [];        // 房间玩家列表（服务器 authoritative 顺序）
    private lanHost: PlayerInfo | null = null;    // 房主信息
    private lanStarted = false;                 // 游戏是否已开始
    private lanRoomBox: HTMLElement | null = null;// 加入面板的房间列表容器

    constructor(private ctx: Ctx) {
        const c = this.ctx.canvas;
        this.uiLayer = new UILayer(ctx.uiRoot);
        this.pageLayer = this.uiLayer.layer('page', 0, 'auto');
        this.overlayLayer = this.uiLayer.layer('overlay', 50, 'auto');

        c.addEventListener('contextmenu', e => e.preventDefault());
        c.addEventListener('pointerdown', e => {
            if (e.button === 2) { if (this.name === 'play') { if (this.lanMode) { if (this.myTurn) ctx.net.send({ type: 'roll' }); } else ctx.game.startRound(); } return; }
            const [dx, dy] = ctx.toDesign(e.clientX, e.clientY);
            this.drag = { x: dx, y: dy, moved: 0 };
        });
        c.addEventListener('pointermove', e => {
            if (!this.drag) return;
            const [dx, dy] = ctx.toDesign(e.clientX, e.clientY);
            const g = ctx.game;
            g.cam.tx -= (dx - this.drag.x) / g.cam.k;
            g.cam.ty -= (dy - this.drag.y) / g.cam.k;
            this.drag.moved += Math.abs(dx - this.drag.x) + Math.abs(dy - this.drag.y);
            this.drag.x = dx; this.drag.y = dy;
        });
        c.addEventListener('pointerup', e => {
            if (this.drag && e.button === 0 && this.name === 'play' && this.drag.moved < 4) {
                const at = ctx.toDesign(e.clientX, e.clientY);
                if (this.lanMode) { if (this.myTurn) ctx.net.send({ type: 'roll' }); }
                else if (ctx.game.selectedPlayer === false) this.pick(at);
                else ctx.game.startRound(); // 左键整合为掷骰子
            }
            this.drag = null;
        });
        c.addEventListener('wheel', e => {
            e.preventDefault();
            if (this.name !== 'play') return;
            const g = ctx.game;
            g.cam.k0 = clamp(g.cam.k0 * (1 - sign(e.deltaY) * 0.1), g.cam.minK, g.cam.maxK);
        }, { passive: false });
        c.addEventListener('touchstart', e => {
            if (this.name !== 'play') return;
            if (e.touches.length === 2) {
                const [a, b] = e.touches;
                this.pinch = { id1: a.identifier, id2: b.identifier, dist: this.touchDist(a, b) };
            }
        }, { passive: false });
        c.addEventListener('touchmove', e => {
            if (this.name !== 'play') return;
            e.preventDefault();
            if (!this.pinch || e.touches.length < 2) return;
            const a = Array.from(e.touches).find((t: Touch) => t.identifier === this.pinch!.id1);
            const b = Array.from(e.touches).find((t: Touch) => t.identifier === this.pinch!.id2);
            if (!a || !b) return;
            const g = ctx.game;
            const dist = this.touchDist(a, b);
            g.cam.k0 = clamp(g.cam.k0 * (dist / this.pinch.dist), g.cam.minK, g.cam.maxK);
            this.pinch.dist = dist;
        }, { passive: false });
        c.addEventListener('touchend', e => {
            if (this.pinch && e.touches.length < 2) this.pinch = null;
        });
        c.addEventListener('touchcancel', () => { this.pinch = null; });
        window.addEventListener('keydown', e => {
            if (e.repeat) return;
            const g = ctx.game;
            if (this.name === 'quit') {
                e.preventDefault();
                if (e.key === 'Escape') this.back();
                else if (e.key === 'Enter') this.confirmQuit();
                return;
            }
            if (this.name === 'play') {
                if (e.key === 'Enter' || e.key === ' ') {
                    if (this.lanMode) { if (this.myTurn) ctx.net.send({ type: 'roll' }); if (e.key === ' ') e.preventDefault(); }
                    else g.startRound();
                }
                else if (e.key === 'Escape') this.showQuit('play');
            }
        });
        // “指定玩家”模式下弹出对话框选择玩家（不再依赖在地图上点小棋子）
        ctx.game.onSelectMode = (on) => { if (on) this.showSelectPlayerDialog(); else this.hideSelectPlayerDialog(); };
    }

    /** “指定玩家”对话框：列出所有可选玩家，点名字完成指定 */
    private showSelectPlayerDialog() {
        const ctx = this.ctx;
        this.overlayLayer.textContent = '';
        this.uiLayer.show('overlay');
        const dim = el('', 'position:absolute;inset:0;background:rgba(0,0,0,.62);pointer-events:none');
        this.overlayLayer.appendChild(dim);
        const t = el('t stroked-inv', 'left:500px;top:180px;color:#101010;font-size:60px;transform:translate(-50%,-50%)', LANG.play_choosePlayer);
        this.overlayLayer.appendChild(t);
        const hint = el('t stroked-inv', 'left:500px;top:248px;color:#fdfdfd;font-size:24px;transform:translate(-50%,-50%)', '点击下方玩家名称完成指定');
        this.overlayLayer.appendChild(hint);
        const box = document.createElement('div');
        box.style.cssText = 'left:500px;top:330px;width:560px;position:absolute;transform:translateX(-50%);display:flex;flex-direction:column;gap:12px;';
        let any = false;
        for (const p of ctx.game.players) {
            if (!p.canBeSelected) continue;
            any = true;
            const b = document.createElement('button');
            b.textContent = p.name;
            b.style.cssText = 'width:100%;height:64px;border:none;background:#fff;border:2px solid #DBDBDB;border-radius:8px;font-size:28px;color:#101010;cursor:pointer;';
            b.addEventListener('pointerdown', e => e.stopPropagation());
            b.addEventListener('click', () => {
                if (this.lanMode) ctx.net.send({ type: 'select', playerId: p.id });
                else ctx.game.selectedPlayer = p;
                this.hideSelectPlayerDialog();
            });
            box.appendChild(b);
        }
        if (!any) box.appendChild(el('', 'color:#101010;font-size:26px;text-align:center', '没有可选玩家'));
        this.overlayLayer.appendChild(box);
        this.selectPlayerBox = box;
    }

    private hideSelectPlayerDialog() {
        if (this.selectPlayerBox) { this.selectPlayerBox.remove(); this.selectPlayerBox = null; }
        this.uiLayer.hide('overlay');
    }

    // original: click picks player within 40/k, or zooms to midpoint of two clicked
    private pick([dx, dy]: [number, number]) {
        const g = this.ctx.game;
        const wx = g.cam.x + (dx - DESIGN_W / 2) / g.cam.k;
        const wy = g.cam.y + (dy - DESIGN_H / 2) / g.cam.k;
        let closest: Player | null = null;
        for (const p of g.players) {
            if (!p.canBeSelected) continue;
            if (Math.hypot(p.x - wx, p.y - wy) > 40 / g.cam.k) continue;
            if (closest) {
                g.cam.tx = (p.x + closest.x) / 2; g.cam.ty = (p.y + closest.y) / 2;
                g.cam.k0 = clamp(g.cam.k * 2, g.cam.minK, g.cam.maxK);
                return;
            }
            closest = p;
        }
        if (closest) g.selectedPlayer = closest;
    }

    private touchDist(a: Touch, b: Touch) {
        return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    }

    goTitle() {
        const ctx = this.ctx;
        this.name = 'title'; this.anim = 1;
        this.uiLayer.showPage('page');
        this.pageLayer.textContent = '';
        this.removePlayQuit();
        ctx.canvas.style.display = '';
        ctx.renderer.setBoardVisible(false);
        ctx.ui.setWorldVisible(false);
        this.pageLayer.appendChild(el('t', 'left:500px;top:100px;color:#101010;font-size:90px;transform:translate(-50%,-50%)', LANG.menu_title));
        this.pageLayer.appendChild(el('t', 'left:500px;top:210px;color:#101010;font-size:30px;transform:translate(-50%,-50%)', LANG.menu_info));
        const icons: [Rect, number][] = [[UIQ.skin, 0], [UIQ.doodle, 1], [UIQ.gacha, 2], [UIQ.settings, 3], [UIQ.subscribe, 4]];
        icons.forEach(([q, i]) => {
            const b = icon('/assets/ui.png', q, 85);
            b.style.cssText += `;position:absolute;left:${950 - 42}px;top:${50 + 95 * i - 42}px;` +
                'border:4px solid transparent;border-radius:30px;background-color:#fdfdfd;opacity:.45;pointer-events:none';
            this.pageLayer.appendChild(b);
        });
        button(ctx, 240, 420, 180, 80, LANG.menu_offline, 40, C.D, C.dL, 'transparent', () => this.mapMenu(), this.pageLayer);
        button(ctx, 500, 420, 180, 80, LANG.menu_lan, 40, C.D, C.dL, 'transparent', () => this.subMenu('lan'), this.pageLayer);
        this.quitButton(ctx, 'title');
        this.addFumo();
        ctx.setBgm('menu');
    }

    private fumoQuad(): Rect {
        const d = this.fumoDmg;
        if (d < 20) return FUMO.normal;
        if (d < 40) return FUMO.squashed;
        if (d < 60) return FUMO.dead;
        if (d < 200) return FUMO.rip[Math.min(5, Math.floor((d - 60) / 14))];
        return FUMO.ghost;
    }

    private addFumo() {
        // original: GC.draw(..., fumo.x, fumo.y+65, ..., w/2, h) in the down-left transform
        // => image bottom-centre sits at design (60, 595)
        const e = icon('/assets/ui.png', FUMO.normal, 128);
        e.style.cssText += `;position:absolute;left:-4px;bottom:5px;cursor:pointer;pointer-events:auto;transform-origin:bottom center`;
        this.pageLayer.appendChild(e);
        e.addEventListener('pointerdown', ev => {
            ev.stopPropagation();
            this.fumoDmg = (this.fumoDmg + 1) % 202;
            const q = this.fumoQuad();
            e.style.backgroundPosition = `${-q[0]}px ${-q[1]}px`;
            e.style.height = q[3] + 'px';
            e.style.width = q[2] + 'px';
            const d = this.fumoDmg;
            const base = 'translateZ(0)';
            // every damage stage gets its own click feedback, anchored at bottom centre
            if (d < 20) {
                e.animate([
                    { transform: `scaleX(1.7) scaleY(0.6) ${base}` },
                    { transform: `scaleX(1) scaleY(1) ${base}` }
                ], { duration: 500, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
            } else if (d < 40) {
                e.animate([
                    { transform: `scale(1.12) ${base}` },
                    { transform: `scale(1) ${base}` }
                ], { duration: 300, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
            } else if (d < 60) {
                e.animate([
                    { transform: `scale(0.88) ${base}` },
                    { transform: `scale(1) ${base}` }
                ], { duration: 300, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
            } else if (d < 200) {
                e.animate([
                    { transform: `rotate(-10deg) ${base}` },
                    { transform: `rotate(10deg) ${base}` },
                    { transform: `rotate(0) ${base}` }
                ], { duration: 600, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
            } else if (d < 202) {
                e.animate([
                    { transform: `translateY(-8px) ${base}` },
                    { transform: `translateY(8px) ${base}` },
                    { transform: `translateY(0) ${base}` }
                ], { duration: 700, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' });
            }
        });
    }

    private subMenu(kind: 'lan') {
        const page = fpage(LANG.menu_subTitle[kind], this.pageLayer);
        fbutton(80, LANG.menu_create, 40, C.lG, C.D, () => this.lanCreate(), page, 260);
        fbutton(80, LANG.menu_join, 40, C.lS, C.D, () => this.lanJoin(), page, 260);
        fbutton(88, LANG.menu_back, 40, C.DL, C.D, () => this.goTitle(), page, 220);
    }

    // ------------------------------------------------------------------ 创建房间（房主，同时也是本机服务器）
    private lanCreate() {
        const ctx = this.ctx;
        const page = fpage('创建房间', this.pageLayer);

        const roomName = finp('text', '我的房间', 340);
        frow(page, '房间名').appendChild(roomName);

        // 地图选择
        const mapRow = frow(page, '地图');
        let useRandom = false;
        const mapDefaultBtn = fbutton(46, '默认地图', 26, C.lG, C.D, () => { useRandom = false; mapDefaultBtn.style.background = C.lG; mapRandomBtn.style.background = 'transparent'; }, mapRow, 200);
        const mapRandomBtn = fbutton(46, '随机地图', 26, C.lS, C.D, () => { useRandom = true; mapDefaultBtn.style.background = 'transparent'; mapRandomBtn.style.background = C.lS; }, mapRow, 220);

        // 地图长度（仅随机地图生效）
        const mapLen = finp('number', '60', 120);
        mapLen.style.textAlign = 'center';
        frow(page, '地图长度').appendChild(mapLen);

        // 选择角色
        frow(page, '选择角色', 28);
        let mySkin: SkinName = SKIN_NAMES[0];
        const skinWrap = document.createElement('div');
        skinWrap.style.cssText = 'width:640px;height:130px;flex:none;overflow-x:auto;display:flex;gap:12px;align-items:flex-start;padding:6px;border:2px solid #DBDBDB;border-radius:10px;background:rgba(255,255,255,.7);';
        const skinGrid = document.createElement('div'); skinGrid.style.cssText = 'display:flex;gap:12px;';
        skinWrap.appendChild(skinGrid); page.appendChild(skinWrap);
        const renderSkins = () => {
            skinGrid.textContent = '';
            for (const s of SKIN_NAMES) {
                const on = s === mySkin;
                const t = document.createElement('div');
                t.style.cssText = `display:flex;flex-direction:column;align-items:center;gap:5px;border:${on ? '3px solid #007BFF' : '3px solid transparent'};border-radius:8px;padding:5px;background:rgba(255,255,255,.85);cursor:pointer;pointer-events:auto;`;
                const img = document.createElement('img'); img.src = `assets/chess/${s}/normal.png`;
                img.style.cssText = 'width:60px;height:60px;image-rendering:pixelated;pointer-events:auto;'; img.draggable = false;
                const name = document.createElement('div'); name.textContent = s;
                name.style.cssText = 'color:#101010;font-size:15px;white-space:nowrap;width:60px;text-align:center;overflow:hidden;text-overflow:ellipsis;';
                t.appendChild(img); t.appendChild(name);
                t.addEventListener('pointerdown', e => e.stopPropagation());
                t.addEventListener('click', () => { mySkin = s; renderSkins(); });
                skinGrid.appendChild(t);
            }
        };
        renderSkins();

        const actions = frow(page);
        fbutton(72, '创建', 34, C.lG, C.D, () => {
            const player: PlayerInfo = { name: mySkin, skin: mySkin, color: PLAYER_COLORS[0] };
            const len = Number(mapLen.value) || 60;
            const map = useRandom ? generateMap(new RNG(Date.now()), [player], Math.floor(len * 0.6), len) : ctx.defaultMap;
            ctx.net.connect(`ws://${location.hostname}:${DEFAULT_PORT}`, { type: 'create', room: { name: roomName.value || '我的房间', map }, player });
        }, actions, 300);
        fbutton(52, LANG.menu_back, 28, C.DL, C.D, () => this.subMenu('lan'), actions, 220);
    }

    // ------------------------------------------------------------------ 加入房间
    private lanJoin() {
        const ctx = this.ctx;
        const page = fpage('加入房间', this.pageLayer);

        const hostInput = finp('text', location.hostname, 300);
        const portInput = finp('number', String(DEFAULT_PORT), 140);
        const hostRow = frow(page, '主机');
        hostRow.appendChild(hostInput);
        hostRow.appendChild(el('', 'color:#101010', '端口'));
        hostRow.appendChild(portInput);
        const wsUrl = () => `ws://${hostInput.value}:${portInput.value}`;
        const httpUrl = () => `http://${hostInput.value}:${portInput.value}`;

        const roomIdInput = finp('text', '', 350);
        frow(page, '房间ID').appendChild(roomIdInput);

        this.lanRoomBox = document.createElement('div');
        this.lanRoomBox.style.cssText = 'width:520px;height:110px;flex:none;overflow-y:auto;border:2px solid #DBDBDB;border-radius:8px;background:rgba(255,255,255,.6);';
        page.appendChild(this.lanRoomBox);
        const renderRooms = (rooms: Array<{ roomId: string; name: string; players: number; maxPlayers: number; status: string }>) => {
            if (!this.lanRoomBox) return;
            this.lanRoomBox.textContent = '';
            for (const r of rooms) {
                const b = document.createElement('button');
                b.textContent = `${r.name}  (${r.players}/${r.maxPlayers}) ${r.status}`;
                b.style.cssText = 'display:block;width:100%;padding:8px 10px;border:none;background:rgba(255,255,255,.7);text-align:left;cursor:pointer;font-size:18px;border-bottom:1px solid #cfcfcf;';
                b.addEventListener('click', ev => { ev.stopPropagation(); roomIdInput.value = r.roomId; });
                this.lanRoomBox.appendChild(b);
            }
        };
        const fetchRooms = (path: string) => {
            fetch(httpUrl() + path).then(r => r.json()).then((data: any) => {
                renderRooms(Array.isArray(data) ? data : (data.rooms || []));
            }).catch(() => { ctx.toast('获取房间列表失败'); });
        };
        const findRow = frow(page);
        fbutton(40, '查找本机房间', 22, C.lS, C.D, () => fetchRooms('/api/rooms'), findRow, 180);
        fbutton(40, '局域网发现', 22, C.lS, C.D, () => fetchRooms('/api/discover'), findRow, 180);

        frow(page, '选择角色', 28);
        let mySkin: SkinName = SKIN_NAMES[0];
        const skinWrap = document.createElement('div');
        skinWrap.style.cssText = 'width:520px;height:100px;flex:none;overflow-x:auto;display:flex;gap:12px;align-items:flex-start;padding:6px;border:2px solid #DBDBDB;border-radius:10px;background:rgba(255,255,255,.7);';
        const skinGrid = document.createElement('div'); skinGrid.style.cssText = 'display:flex;gap:12px;';
        skinWrap.appendChild(skinGrid); page.appendChild(skinWrap);
        const renderSkins = () => {
            skinGrid.textContent = '';
            for (const s of SKIN_NAMES) {
                const on = s === mySkin;
                const t = document.createElement('div');
                t.style.cssText = `display:flex;flex-direction:column;align-items:center;gap:5px;border:${on ? '3px solid #007BFF' : '3px solid transparent'};border-radius:8px;padding:5px;background:rgba(255,255,255,.85);cursor:pointer;pointer-events:auto;`;
                const img = document.createElement('img'); img.src = `assets/chess/${s}/normal.png`;
                img.style.cssText = 'width:60px;height:60px;image-rendering:pixelated;pointer-events:auto;'; img.draggable = false;
                const name = document.createElement('div'); name.textContent = s;
                name.style.cssText = 'color:#101010;font-size:15px;white-space:nowrap;width:60px;text-align:center;overflow:hidden;text-overflow:ellipsis;';
                t.appendChild(img); t.appendChild(name);
                t.addEventListener('pointerdown', ev => ev.stopPropagation());
                t.addEventListener('click', () => { mySkin = s; renderSkins(); });
                skinGrid.appendChild(t);
            }
        };
        renderSkins();

        const actions = frow(page);
        fbutton(56, '加入', 30, C.lG, C.D, () => {
            const player: PlayerInfo = { name: mySkin, skin: mySkin, color: PLAYER_COLORS[0] };
            ctx.net.connect(wsUrl(), { type: 'join', roomId: roomIdInput.value.trim(), player });
        }, actions, 240);
        fbutton(52, LANG.menu_back, 28, C.DL, C.D, () => this.subMenu('lan'), actions, 220);
    }

    lanRoomList(rooms: RoomInfo[]) {
        if (!this.lanRoomBox) return;
        this.lanRoomBox.textContent = '';
        for (const r of rooms) {
            const b = document.createElement('button');
            b.textContent = `${r.name}  (${r.players}/${r.maxPlayers}) ${r.status}`;
            b.style.cssText = 'display:block;width:100%;padding:8px 10px;border:none;background:rgba(255,255,255,.7);text-align:left;cursor:pointer;font-size:18px;border-bottom:1px solid #cfcfcf;';
            this.lanRoomBox.appendChild(b);
        }
    }

    // ------------------------------------------------------------------ 加入后等待室 / 房主开始
    lanJoined(playerId: number, map: MapData, player: PlayerInfo) {
        this.myPlayerId = playerId;
        this.lanMap = map;
        this.lanPlayers = [player];
        this.lanHost = null;
        this.lanStarted = false;
        this.myTurn = false;
        this.lanMode = true;
        this.lanWaiting();
    }

    lanRoomState(state: RoomState) {
        this.lanPlayers = state.players;
        this.lanHost = state.host ?? null;
        if (!this.lanStarted && this.lanMap && this.ctx.game.players.length !== state.players.length) {
            // 按服务器玩家顺序建立本地玩家对象，使 applySyncState 按索引对齐
            this.ctx.newGame(this.lanMap, state.players);
        }
        // 游戏已开始时有人中途退出：只更新玩家列表，不切回等候室 UI，保持在游戏中继续
        if (!this.lanStarted) this.lanWaiting();
    }

    private lanWaiting() {
        const ctx = this.ctx;
        this.overlayLayer.textContent = '';
        this.uiLayer.hideAll();
        this.pageLayer.style.display = '';
        const page = fpage('等待室', this.pageLayer);
        const list = document.createElement('div');
        list.style.cssText = 'width:520px;flex:none;';
        for (const p of this.lanPlayers) {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:6px 8px;border-bottom:1px solid #cfcfcf;';
            row.textContent = p.name + ' (' + p.skin + ')';
            list.appendChild(row);
        }
        page.appendChild(list);
        const me = this.myPlayerId != null ? this.lanPlayers[this.myPlayerId - 1] : undefined;
        const isHost = !!this.lanHost && me && this.lanHost.name === me.name && this.lanHost.skin === me.skin;
        if (isHost) {
            fbutton(64, '开始游戏', 30, C.lG, C.D, () => {
                ctx.net.send({ type: 'start' });
            }, page, 260);
        } else {
            page.appendChild(el('', 'color:#101010;font-size:26px;text-align:center', '等待房主开始游戏...'));
        }
        fbutton(56, '离开房间', 28, C.DL, C.D, () => this.lanLeave(), page, 220);
    }

    private lanLeave() {
        this.ctx.net.send({ type: 'leave' });
        this.ctx.net.disconnect();
        this.lanEnd();
        this.goTitle();
    }

    private lanEnd() {
        this.lanMode = false;
        this.myPlayerId = null;
        this.myTurn = false;
        this.lanStarted = false;
        this.lanMap = null;
        this.lanPlayers = [];
        this.lanHost = null;
    }

    // ------------------------------------------------------------------ 进入联机对局（只渲染不同步逻辑）
    private lanPlay() {
        const ctx = this.ctx;
        this.name = 'play'; this.anim = 1;
        this.uiLayer.hideAll();
        this.pageLayer.textContent = '';
        this.overlayLayer.textContent = '';
        ctx.canvas.style.display = '';
        ctx.ui.setWorldVisible(true);
        ctx.renderer.setBoardVisible(true);
        ctx.setBgm('play');
        ctx.game.onTurnChange = (p) => ctx.ui.showTurnHint(p.name);
        this.quitButton(ctx, 'play');
    }

    /** 联机对局结束/解散：清理状态并自动退回主菜单（非联机状态忽略） */
    lanExit() {
        if (!this.lanMode) return;
        this.lanEnd();
        this.goTitle();
    }

    lanGameState(state: GameSyncState) {
        const ctx = this.ctx;
        // 首次进入对局：用服务器下发的地图与玩家列表重建本地 Game，
        // 否则非房主玩家的地图仍是默认地图，applySyncState 会对不上。
        if (!this.lanStarted && this.lanMap) {
            this.ctx.newGame(this.lanMap, this.lanPlayers);
        }
        const removed = applySyncState(ctx.game, state);
        // 清理已离线玩家的渲染资源（棋子 sprite、名字标签、骰子、徽章），
        // 否则离线玩家的名字会残留在界面上
        for (const id of removed) {
            ctx.renderer.removePlayer(id);
            ctx.ui.removePlayer(id);
        }
        this.myTurn = ctx.game.rd.player === (this.myPlayerId ?? -1);
        if (!this.lanStarted) {
            this.lanStarted = true;
            this.lanPlay();
        }
        // 联机选人：服务端卡在 parsePlayer 等待时同步 selecting+canBeSelected，
        // 当前行动玩家弹出选择对话框并发送 select，其他玩家只显示提示。
        if (state.selecting && this.myTurn) {
            if (!this.selectPlayerBox) this.showSelectPlayerDialog();
        } else if (!state.selecting && this.selectPlayerBox) {
            this.hideSelectPlayerDialog();
        }
        // 每帧让镜头跟随当前行动玩家（同单人模式的自动跟随）
        ctx.game.focusPlayer(ctx.game.rd.player);
    }

    private mapMenu() {
        const ctx = this.ctx;
        this.pageLayer.textContent = '';
        this.pageLayer.appendChild(el('t', 'left:500px;top:250px;color:#101010;font-size:50px;transform:translate(-50%,-50%)', LANG.menu_map_title));
        button(ctx, 300, 400, 220, 70, LANG.menu_map_default, 36, C.D, C.dL, 'transparent', () => this.goCharSelect(ctx.defaultMap), this.pageLayer);
        button(ctx, 700, 400, 260, 70, '生成地图', 36, C.D, C.lG, 'transparent', () => {
            const len = Number(slider.value);
            const seed = (Math.random() * 0xffffffff) >>> 0;
            ctx.toast(LANG.toast_seed.replace('%d', String(seed)));
            this.goCharSelect(generateMap(new RNG(seed), ctx.defaultMap.playerData, Math.floor(len * 0.8), len));
        }, this.pageLayer);

        // 滑块：更好看的自定义样式（轨道、拇指）
        this.pageLayer.appendChild(el('t', 'left:500px;top:470px;color:#101010;font-size:32px;transform:translate(-50%,-50%)', '地图长度'));
        const slider = document.createElement('input');
        slider.type = 'range';
        slider.min = '30';
        slider.max = '200';
        slider.value = '60';
        slider.style.cssText =
            'left:180px;top:505px;width:640px;position:absolute;pointer-events:auto;' +
            '-webkit-appearance:none;appearance:none;background:#3C3C3C;height:10px;border-radius:5px;outline:none;' +
            'border:2px solid #DBDBDB;';
        slider.oninput = () => {
            const pct = ((Number(slider.value) - 30) / 170) * 100;
            slider.style.background = `linear-gradient(to right, #B0CCEB ${pct}%, #3C3C3C ${pct}%)`;
            valEl.textContent = slider.value + ' 格';
        };
        // 初始化渐变和数值（默认 60 格）
        slider.style.background = 'linear-gradient(to right, #B0CCEB 17.6%, #3C3C3C 17.6%)';
        this.pageLayer.appendChild(slider);

        const valEl = el('t', 'left:840px;top:505px;color:#101010;font-size:32px;transform:translate(-50%,-50%)', '60 格');
        this.pageLayer.appendChild(valEl);

        // 滑块拇指样式（通过注入 style 标签）
        const style = document.createElement('style');
        style.textContent = `
            input[type=range]::-webkit-slider-thumb {
                -webkit-appearance: none; appearance: none; width: 26px; height: 26px;
                border-radius: 50%; background: #007BFF; border: 3px solid #FDFDFD;
                cursor: pointer; box-shadow: 0 2px 6px rgba(0,0,0,.3);
            }
            input[type=range]::-moz-range-thumb {
                width: 26px; height: 26px; border-radius: 50%; background: #007BFF;
                border: 3px solid #FDFDFD; cursor: pointer; box-shadow: 0 2px 6px rgba(0,0,0,.3);
            }
            input[type=range]::-webkit-slider-runnable-track {
                border: none; height: 10px; border-radius: 5px;
            }
        `;
        document.head.appendChild(style);

        button(ctx, 500, 575, 180, 44, LANG.menu_back, 28, C.D, C.DL, 'transparent', () => this.goTitle(), this.pageLayer);
    }

    /** 选择角色：自定义角色数量与每个角色的皮肤（名字=皮肤名，不可更改，不可重复）。 */
    private goCharSelect(map: MapData) {
        const ctx = this.ctx;
        this.name = 'charSelect'; this.anim = 1;
        this.uiLayer.showPage('page');
        this.pageLayer.textContent = '';
        this.removePlayQuit();
        const page = this.pageLayer;

        page.appendChild(el('t', 'left:500px;top:40px;color:#101010;font-size:56px;transform:translate(-50%,-50%)', '选择角色'));

        // 角色数量滑块（2~6，默认 2）
        page.appendChild(el('t', 'left:500px;top:110px;color:#101010;font-size:34px;transform:translate(-50%,-50%)', '角色数量'));
        const countSlider = document.createElement('input');
        countSlider.type = 'range';
        countSlider.min = '2';
        countSlider.max = String(PLAYER_COLORS.length);
        countSlider.value = '2';
        countSlider.style.cssText =
            'left:500px;top:150px;width:400px;position:absolute;pointer-events:auto;' +
            '-webkit-appearance:none;appearance:none;background:#3C3C3C;height:10px;border-radius:5px;outline:none;' +
            'border:2px solid #DBDBDB;transform:translateX(-50%);';
        const countVal = el('t', 'left:500px;top:185px;color:#101010;font-size:30px;transform:translate(-50%,-50%)', '2 名角色');
        countSlider.oninput = () => {
            countVal.textContent = countSlider.value + ' 名角色';
            renderTiles();
        };
        page.appendChild(countSlider);
        page.appendChild(countVal);

        // 已选皮肤（名字=皮肤名，不可更改；不重复），可滚动网格
        const selected = new Set<SkinName>(['一只略', '关注娘'] as SkinName[]);

        const gridWrap = document.createElement('div');
        gridWrap.style.cssText =
            'left:500px;top:210px;width:940px;height:260px;position:absolute;transform:translateX(-50%);' +
            'overflow-y:auto;overflow-x:hidden;border:2px solid #DBDBDB;border-radius:10px;background:rgba(255,255,255,.4);';
        const grid = document.createElement('div');
        grid.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;justify-content:center;padding:10px;';
        gridWrap.appendChild(grid);
        page.appendChild(gridWrap);

        const startBtn = button(ctx, 500, 505, 300, 70, '开始游戏', 34, C.D, C.lG, 'transparent', () => {
            const n = selected.size;
            const maxN = Number(countSlider.value);
            if (n < 2 || n > maxN) return;
            const playerData = Array.from(selected).map((skin, i) => ({
                name: skin,
                skin,
                color: PLAYER_COLORS[i % PLAYER_COLORS.length],
            }));
            this.goPlay(map, undefined, playerData);
        }, page);
        startBtn.style.display = 'flex'; // ensure flex layout for centering text

        const setStartEnabled = () => {
            const n = selected.size;
            const maxN = Number(countSlider.value);
            startBtn.style.opacity = (n >= 2 && n <= maxN) ? '1' : '.45';
        };

        const tileFor = (skin: SkinName) => {
            const on = selected.has(skin);
            const t = document.createElement('div');
            t.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:6px;' +
                `border:${on ? '3px solid #007BFF' : '3px solid transparent'};border-radius:10px;` +
                'padding:8px;background:rgba(255,255,255,.8);cursor:pointer;pointer-events:auto;';
            const img = document.createElement('img');
            img.src = `assets/chess/${skin}/normal.png`;
            img.style.cssText = 'width:86px;height:86px;image-rendering:pixelated;display:block;pointer-events:auto;';
            img.draggable = false;
            const name = document.createElement('div');
            name.textContent = skin;
            name.style.cssText = 'color:#101010;font-size:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;width:86px;text-align:center;';
            t.appendChild(img);
            t.appendChild(name);
            t.addEventListener('pointerdown', e => { e.stopPropagation(); });
            t.addEventListener('click', () => {
                const maxN = Number(countSlider.value);
                if (on) {
                    if (selected.size > 2) selected.delete(skin); // 至少保留 2 名
                } else {
                    if (selected.size < maxN) selected.add(skin);
                }
                renderTiles();
            });
            return t;
        };

        const renderTiles = () => {
            grid.textContent = '';
            const maxN = Number(countSlider.value);
            for (const skin of SKIN_NAMES) {
                if (selected.size >= maxN && !selected.has(skin)) continue; // 超过上限且未选，不可再选
                grid.appendChild(tileFor(skin));
            }
            setStartEnabled();
        };
        renderTiles();

        button(ctx, 500, 585, 180, 55, LANG.menu_back, 30, C.D, C.DL, 'transparent', () => this.goTitle(), page);
    }

    goPlay(map?: MapData, toast: string = LANG.toast_demo, playerData?: PlayerInfo[]) {
        const ctx = this.ctx;
        this.name = 'play'; this.anim = 1;
        this.uiLayer.hideAll();
        this.pageLayer.textContent = '';
        this.overlayLayer.textContent = '';
        ctx.canvas.style.display = '';
        ctx.newGame(map, playerData);
        ctx.ui.setWorldVisible(true);
        ctx.renderer.setBoardVisible(true);
        ctx.setBgm('play');
        ctx.toast(toast, 5);
        ctx.game.onTurnChange = (p) => ctx.ui.showTurnHint(p.name);
        this.quitButton(ctx, 'play');
    }

    /** main.lua QuitButton: button_invis pos{0,0} x=40 y=40 w=60 -> centre (40,40) */
    private quitButton(ctx: Ctx, from: 'title' | 'play') {
        const q = icon('/assets/ui.png', UIQ.exit, 60);
        const target = from === 'title' ? this.pageLayer : ctx.uiRoot;
        q.style.cssText += ';position:absolute;left:10px;top:10px;pointer-events:auto;cursor:pointer';
        q.addEventListener('pointerdown', e => { e.stopPropagation(); this.showQuit(from); });
        target.appendChild(q);
        if (from === 'play') this.playQuit = q;
    }

    private removePlayQuit() {
        if (this.playQuit) { this.playQuit.remove(); this.playQuit = null; }
    }

    showEnd(winner: Player) {
        const ctx = this.ctx;
        this.name = 'end'; this.anim = 1;
        this.overlayLayer.textContent = '';
        this.uiLayer.show('overlay');
        this.overlayLayer.appendChild(el('', 'position:absolute;inset:0;background:rgba(0,0,0,.62);pointer-events:none'));
        const t = el('t stroked-inv', 'left:500px;color:#101010;font-size:120px;transform:translate(-50%,-50%)',
            winner.name + '胜利!');
        this.overlayLayer.appendChild(t);
        const b = button(ctx, 500, 400, 300, 100, LANG.leave_sure, 30, C.L, C.LS, C.S, () => this.goTitle(), this.overlayLayer);
        // both fly in from off-screen (y offset in design px, +300 above final spot)
        this.slideNodes = [[t, 200], [b, 350]];
        this.slide();
    }

    private slide() {
        const off = 300 * this.anim * this.anim;
        for (const [n, base] of this.slideNodes) n.style.top = base - off + 'px';
    }

    showQuit(from: 'title' | 'play') {
        const ctx = this.ctx;
        this.name = 'quit'; this.from = from; this.anim = 1;
        this.overlayLayer.textContent = '';
        this.uiLayer.show('overlay');
        // dim 背景不拦截点击，确保按钮可被点中
        const dim = el('', 'position:absolute;inset:0;background:rgba(0,0,0,.62);pointer-events:none');
        this.overlayLayer.appendChild(dim);
        const t = el('t stroked-inv', 'left:500px;color:#101010;font-size:120px;transform:translate(-50%,-50%)',
            from === 'play' ? LANG.quit_title_back : LANG.quit_title_quit);
        this.overlayLayer.appendChild(t);
        const no = button(ctx, 320, 400, 300, 100, LANG.quit_back, 30, C.D, C.dL, C.LD, () => this.back(), this.overlayLayer);
        const yes = button(ctx, 680, 400, 300, 100, LANG.quit_sure, 30, C.D, C.LR, C.R, () => this.confirmQuit(), this.overlayLayer);
        this.slideNodes = [[t, 200], [no, 350], [yes, 350]];
        this.slide();
    }

    back() { if (this.from === 'play') { this.uiLayer.hide('overlay'); this.name = 'play'; } else this.goTitle(); }

    confirmQuit() {
        this.uiLayer.hide('overlay');
        this.ctx.toast('感谢！');
        if (this.lanMode) {
            this.ctx.net.send({ type: 'leave' });
            this.ctx.net.disconnect();
        }
        this.goTitle();
    }

    update(dt: number) {
        if (this.name === 'end' || this.name === 'quit') {
            this.anim = Math.max(0, this.anim - dt * 4);
            this.slide();
        }
    }
}
