import { DESIGN_H, DESIGN_W, SKIN_FACES, SKIN_NAMES } from './const';
import { updateAnim } from './anim';
import { Game } from './game';
import type { MapData, PlayerInfo } from './map';
import { Renderer, type Images } from './render';
import { Scenes, type Ctx } from './scenes';
import { Ui } from './ui';
import { NetworkManager } from './net';
import { applySyncState } from './sync';
import type { Player } from './player';

const SKINS = SKIN_NAMES;

async function loadImage(src: string): Promise<HTMLImageElement> {
    const img = new Image();
    img.src = src;
    await img.decode();
    return img;
}

async function loadImages(): Promise<Images> {
    const files: [string, string][] = [
        ['game', 'game.png'],
        ['ui', 'ui.png'],
        ...[1, 2, 3, 4, 5, 6].map((n): [string, string] => [`bg${n}`, `bg_anim/${n}.png`]),
    ];
    for (const skin of SKINS)
        for (const face of ['base', ...SKIN_FACES])
            files.push([`skin_${skin}_${face}`, `chess/${skin}/${face}.png`]);

    const images: Images = {};
    await Promise.all(files.map(async ([key, file]) => {
        images[key] = await loadImage(`assets/${file}`);
    }));
    return images;
}

const BGM = { MENU_VOL: .7, PLAY_VOL: 1, LOOP_FROM: 7.4419, LOOP_END: 66.9767 };

function boot() {
    const net = new NetworkManager();

    let pendingJoin: { roomId: string; player: PlayerInfo } | null = null;

    net.onConnect(() => {
        if (pendingJoin) {
            const { roomId, player } = pendingJoin;
            pendingJoin = null;
            net.send({ type: 'join', roomId, player });
        }
    });

    const bgm = new Audio('assets/music/main.ogg');
    bgm.loop = true;

    const musicTime = () => bgm.currentTime || performance.now() / 1000;

    const play = async () => {
        await document.fonts.load('40px XiaolaiSC');
        const [images, defaultMap] = await Promise.all([
            loadImages(),
            fetch('assets/map/lue_first.json').then(res => res.json() as Promise<MapData>),
        ]);
        let currentMap = defaultMap;

        const canvas = document.querySelector<HTMLCanvasElement>('#gl')!;
        const world = document.querySelector<HTMLElement>('#world')!;
        const hud = document.querySelector<HTMLElement>('#ui-hud')!;
        const uiRoot = document.querySelector<HTMLElement>('#ui')!;   // Scenes 菜单/覆盖层根节点
        const toastEl = document.querySelector<HTMLElement>('#toast')!;
        const design = document.querySelector<HTMLElement>('#design')!;

        const game = new Game();
        game.build(defaultMap);
        game.onWin = winner => scenes.showEnd(winner);

        const renderer = new Renderer();
        await renderer.init(canvas, images);
        renderer.build(game); // title screen only shows the bg_anim backdrop; goPlay() shows the board

        const ui = new Ui(world, hud, toastEl);
        const ctx: Ctx = {
            game,
            ui,
            renderer,
            uiRoot,
            canvas,
            defaultMap,
            net,
            toDesign: (cx, cy) => {
                const rect = design.getBoundingClientRect();
                return [(cx - rect.left) / scale, (cy - rect.top) / scale];
            },
            toast: (msg, sec) => ui.toast(msg, sec),
            setBgm: mode => {
                bgm.volume = mode === 'play' ? BGM.PLAY_VOL : BGM.MENU_VOL;
                if (bgm.paused) bgm.play().catch(() => {});
            },
            newGame: (map?: MapData, playerData?: PlayerInfo[]) => {
                if (map) currentMap = map;
                if (playerData) currentMap.playerData = playerData;
                game.build(currentMap);
                renderer.build(game);
                ui.build(game);
            },
        };
        const scenes = new Scenes(ctx);
        ui.build(game);

        net.onMessage((msg) => {
            switch (msg.type) {
                case 'gameState': {
                    if (scenes.lanMode) scenes.lanGameState(msg.state);
                    else applySyncState(game, msg.state);
                    break;
                }
                case 'turn':
                    ui.showTurnHint(msg.name);
                    if (scenes.lanMode) scenes.myTurn = (scenes.myPlayerId ?? -1) === msg.playerId;
                    break;
                case 'result':
                    if (scenes.lanMode) ctx.toast(`${msg.winner.name} 到达终点!`, 4);
                    else scenes.showEnd(msg.winner as unknown as Player);
                    break;
                case 'over':
                    ctx.toast(msg.msg || '对局结束', 4);
                    scenes.lanExit();
                    break;
                case 'error':
                    ui.toast(msg.msg, 4);
                    break;
                case 'joined':
                    scenes.lanJoined(msg.playerId, msg.map as MapData, msg.player);
                    break;
                case 'roomState':
                    scenes.lanRoomState(msg.state);
                    break;
                case 'roomList':
                case 'discover':
                    scenes.lanRoomList(msg.rooms);
                    break;
                default:
                    break;
            }
        });

        scenes.goTitle();

        let scale = 1;
        const resize = () => {
            const w = innerWidth, h = innerHeight;
            scale = h / w >= DESIGN_H / DESIGN_W ? w / DESIGN_W : h / DESIGN_H;
            const ox = (w - DESIGN_W * scale) / 2, oy = (h - DESIGN_H * scale) / 2;
            design.style.transform = `translate(${ox}px,${oy}px) scale(${scale})`;
        };
        addEventListener('resize', resize);
        resize();

        addEventListener('pointerdown', () => {
            if (bgm.paused) bgm.play().catch(() => {});
        }, { once: true });

        let last = performance.now();
        const frame = (now: number) => {
            const dt = Math.min(.05, (now - last) / 1000);
            last = now;
            const t = musicTime();
            if (t > BGM.LOOP_END) bgm.currentTime = t - BGM.LOOP_END + BGM.LOOP_FROM;
            game.bgTime = bgm.currentTime || t;
            updateAnim(dt);
            game.update(dt);
            ui.sync(game, dt);
            scenes.update(dt);
            requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
    };

    play().catch(err => {
        console.error(err);
        document.body.textContent = String(err);
    });
}

boot();