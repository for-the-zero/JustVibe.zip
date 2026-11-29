import * as pc from 'playcanvas';
import { DESIGN_H, DESIGN_W, PIECE_SIZE, Q, QTILE, UIQ, type Rect, type SkinFace, SHADE } from './const';
import type { Game } from './game';
import type { Player } from './player';

const RAD = 180 / Math.PI;

export type Images = Record<string, HTMLImageElement>;

interface Sprite { e: pc.Entity; w: number; h: number; }

export class Renderer {
    app!: pc.AppBase;
    device!: pc.GraphicsDevice;
    cam!: pc.Entity;
    game!: Game;
    imgs!: Images;
    tex: Record<string, pc.Texture> = {};
    matCache = new Map<string, pc.StandardMaterial>();

    // static sprites
    bgSprites: Sprite[] = [];
    zoneSprites: Sprite[] = [];
    decoSprites: Sprite[] = [];
    linkSprites: Sprite[] = [];
    tileSprites: Sprite[] = [];
    iconSprites: Sprite[] = [];
    // per player
    pieces = new Map<number, { base: pc.Entity; face: pc.Entity; shade: pc.Entity; target: pc.Entity }>();

    async init(canvas: HTMLCanvasElement, images: Images) {
        this.imgs = images;
        // ponytail: webgl2 only — the WebGPU path mangles alpha on canvas-backed textures (pieces went black)
        const device = await pc.createGraphicsDevice(canvas, { deviceTypes: ['webgl2'], antialias: true });
        const app = new pc.AppBase(canvas);
        const o = new pc.AppOptions();
        o.graphicsDevice = device;
        o.componentSystems = [pc.CameraComponentSystem, pc.RenderComponentSystem];
        app.init(o);
        app.setCanvasFillMode(pc.FILLMODE_NONE);
        app.setCanvasResolution(pc.RESOLUTION_FIXED, DESIGN_W, DESIGN_H);
        app.scene.ambientLight = new pc.Color(1, 1, 1);
        this.device = device;
        this.app = app;

        this.cam = new pc.Entity('cam');
        this.cam.addComponent('camera', {
            projection: pc.PROJECTION_ORTHOGRAPHIC,
            orthoHeight: 300 / 100,
            clearColor: new pc.Color(.89, .89, .89),
            nearClip: 0.1,
            farClip: 100,
        });
        this.cam.setEulerAngles(-90, 0, 0);
        app.root.addChild(this.cam);

        app.start();
        this.tick();
    }

    private tick() {
        this.app.on('update', () => this.sync());
        this.app.on('destroy', () => this.dispose());
    }

    private mat(id: string, tex: pc.Texture, tint: string, alpha: number) {
        let m = this.matCache.get(id);
        if (m) return m;
        m = new pc.StandardMaterial();
        m.diffuseMap = tex;
        // the diffuse map's alpha does NOT reach the fragment alpha in StandardMaterial
        m.opacityMap = tex;
        m.opacityMapChannel = 'a';
        m.diffuse = new pc.Color(...(hexRGB(tint) as [number, number, number]));
        m.opacity = alpha;
        m.blendType = pc.BLEND_NORMAL;
        m.cull = pc.CULLFACE_NONE;
        m.useLighting = false;
        m.depthWrite = false;
        m.update();
        this.matCache.set(id, m);
        return m;
    }

    /** ponytail: bake every texture through a canvas — the WebGPU device rejects HTMLImageElement. */
    imageTex(key: string) {
        let t = this.tex[key];
        if (!t) {
            const img = this.imgs[key];
            const cv = document.createElement('canvas');
            cv.width = img.naturalWidth;
            cv.height = img.naturalHeight;
            cv.getContext('2d')!.drawImage(img, 0, 0);
            t = new pc.Texture(this.device, { width: cv.width, height: cv.height, mipmaps: false, name: key });
            t.setSource(cv);
            this.tex[key] = t;
        }
        return t;
    }

    /** One atlas sub-rect baked into its own texture: no tiling/offset, so no sampler surprises. */
    quadTex(key: string, q: Rect) {
        const id = `q${key}${q.join(',')}`;
        let t = this.tex[id];
        if (!t) {
            const cv = document.createElement('canvas');
            cv.width = q[2];
            cv.height = q[3];
            cv.getContext('2d')!.drawImage(this.imgs[key], q[0], q[1], q[2], q[3], 0, 0, q[2], q[3]);
            t = new pc.Texture(this.device, { width: q[2], height: q[3], mipmaps: false, name: id });
            t.setSource(cv);
            this.tex[id] = t;
        }
        return t;
    }

    atlasMat(key: string, q: Rect, tint = '#ffffff', alpha = 1) {
        return this.mat(`A${key}${q.join(',')}${tint}${alpha}`, this.quadTex(key, q), tint, alpha);
    }

    private plainMat(key: string, tint = '#ffffff', alpha = 1) {
        return this.mat(`P${key}${tint}${alpha}`, this.imageTex(key), tint, alpha);
    }

    private make(mat: pc.StandardMaterial, w: number, h: number, x: number, y: number, z: number, rot = 0): Sprite {
        // ponytail: fresh entity per sprite — cloning the proto loses the render component
        const e = new pc.Entity();
        e.addComponent('render', { type: 'plane', castShadows: false });
        this.app.root.addChild(e);
        e.render!.material = mat;
        e.setLocalScale(w, 1, h);
        e.setLocalPosition(x, y, z);
        e.setLocalEulerAngles(0, rot * RAD, 0);
        return { e, w, h };
    }

    private canvasTex(name: string, w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
        if (this.tex[name]) return this.tex[name];
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(w));
        cv.height = Math.max(1, Math.round(h));
        draw(cv.getContext('2d')!);
        const t = new pc.Texture(this.device, { width: cv.width, height: cv.height, mipmaps: false, name });
        t.setSource(cv);
        this.tex[name] = t;
        return t;
    }

    build(game: Game) {
        this.game = game;
        this.disposeSprites();
        const map = game.map;
        const k = game.cam.k;

        // background: one entity per anim frame, scaled per frame in sync()
        for (let i = 1; i <= 6; i++) {
            const s = this.make(this.plainMat('bg' + i), 798, 532, 0, -20, 0);
            s.e.enabled = false;
            this.bgSprites.push(s);
        }

        for (const z of map.zones) {
            const px = 32;
            const tex = this.canvasTex(`zone${z.x}|${z.y}|${z.w}|${z.h}`, z.w * px, z.h * px, c => {
                c.strokeStyle = '#000';
                c.lineWidth = z.lw * px;
                c.beginPath();
                c.roundRect(c.lineWidth / 2, c.lineWidth / 2, c.canvas.width - c.lineWidth, c.canvas.height - c.lineWidth, 10);
                c.stroke();
            });
            const mat = this.plainMat(`zone${z.x}|${z.y}|${z.w}|${z.h}`);
            const s = this.make(mat, z.w, z.h, z.x + z.w / 2, -1.9, z.y + z.h / 2);
            void tex;
            this.zoneSprites.push(s);
        }

        for (const d of map.decos) {
            const q = (Q as Record<string, Rect>)[d.key];
            const s = this.make(this.atlasMat('game', q), d.w * (d.flip ? -1 : 1), d.h, d.x, -1.8, d.y, d.rot);
            this.decoSprites.push(s);
        }
        for (const l of map.links) {
            this.linkSprites.push(this.make(this.atlasMat('game', Q.path), 64 * .0035, 32 * .0035, l.x, -1.7, l.y, l.rot));
        }
        for (const t of map.tiles) {
            this.tileSprites.push(this.make(this.atlasMat('game', QTILE[t.q]), 256 * .0038, 256 * .0038, t.x, -1.6, t.y, t.rot));
        }
        for (const i of map.icons) {
            const q = (Q as Record<string, Rect>)[i.key];
            this.iconSprites.push(this.make(this.atlasMat('game', q), 64 * .004, 64 * .004, i.x, -1.5, i.y, i.rot));
        }

        for (const p of game.players) {
            const shade = SHADE[p.skin] ?? { shadeX: .013, shadeY: .1, shadeR: .2 };
            const shTex = this.canvasTex('ellipse', 64, 64, c => {
                const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
                g.addColorStop(0, '#fff');
                g.addColorStop(1, 'rgba(255,255,255,0)');
                c.fillStyle = g;
                c.fillRect(0, 0, 64, 64);
            });
            const shadeSprite = this.make(this.plainMat('ellipse', p.color, .4), shade.shadeR * 2, shade.shadeR * 2 * .26,
                p.x + shade.shadeX, 0, p.y + shade.shadeY);
            void shTex;
            const base = this.make(this.plainMat('skin_' + p.skin + '_base'), PIECE_SIZE, PIECE_SIZE, p.x, 0, p.y);
            const face = this.make(this.plainMat('skin_' + p.skin + '_normal'), PIECE_SIZE, PIECE_SIZE, p.x, 0, p.y);
            const target = this.make(this.atlasMat('game', Q.target), .005, .005, p.x, 1, p.y - .3);
            target.e.enabled = false;
            this.pieces.set(p.id, { base: base.e, face: face.e, shade: shadeSprite.e, target: target.e });
        }
        void k;
    }

    /** title screen shows only the bg_anim backdrop, the board appears in play */
    setBoardVisible(v: boolean) {
        for (const list of [this.zoneSprites, this.decoSprites, this.linkSprites, this.tileSprites, this.iconSprites]) {
            for (const s of list) s.e.enabled = v;
        }
        for (const p of this.pieces.values()) {
            p.base.enabled = v;
            p.face.enabled = v;
            p.shade.enabled = v;
        }
    }

    /** 移除指定 id 的玩家棋子 sprite（用于玩家离线后清理，避免残留在界面上） */
    removePlayer(id: number) {
        const sp = this.pieces.get(id);
        if (sp) {
            sp.base.destroy();
            sp.face.destroy();
            sp.shade.destroy();
            sp.target.destroy();
            this.pieces.delete(id);
        }
    }

    private disposeSprites() {
        for (const list of [this.bgSprites, this.zoneSprites, this.decoSprites, this.linkSprites, this.tileSprites, this.iconSprites]) {
            for (const s of list) s.e.destroy();
            list.length = 0;
        }
        for (const s of this.pieces.values()) {
            s.base.destroy();
            s.face.destroy();
            s.shade.destroy();
            s.target.destroy();
        }
        this.pieces.clear();
    }

    dispose() {
        this.disposeSprites();
        this.app.destroy();
    }

    sync() {
        const g = this.game;
        if (!g) return;
        const c = g.cam;
        const k = c.k;
        // camera looks down -Y (euler -90): screen right = +X, screen up = -Z, so origY lives in world Z
        this.cam.setPosition(c.x, 10, c.y);
        (this.cam.camera as any).orthoHeight = DESIGN_H / k / 2;

        // background frame
        const t = g.bgTime ?? 0;
        const frame = Math.min(6, Math.max(1, Math.floor((t * 12.9) % 6 + 1)));
        // ponytail: original draws the frame aspect-fit and centred (min scale, gray bars at the sides)
        const s = Math.min(DESIGN_W / k / 798, DESIGN_H / k / 532);
        this.bgSprites.forEach((bg, i) => {
            bg.e.enabled = i + 1 === frame;
            if (bg.e.enabled) {
                bg.e.setLocalScale(798 * s, 1, 532 * s);
                bg.e.setLocalPosition(c.x, -20, c.y);
            }
        });

        for (const p of g.drawOrder) {
            const sp = this.pieces.get(p.id);
            if (!sp) continue;
            const shade = SHADE[p.skin] ?? { shadeX: .013, shadeY: .1, shadeR: .2 };
            const depth = p.y * .01;
            sp.shade.setLocalPosition(p.x + shade.shadeX, depth - .002, p.y + shade.shadeY);
            sp.base.setLocalPosition(p.x, depth, p.y + .1 - PIECE_SIZE / 2);
            sp.base.setLocalScale(PIECE_SIZE * p.faceDir, 1, PIECE_SIZE);
            sp.face.setLocalPosition(p.x, depth + .001, p.y + .1 - PIECE_SIZE / 2);
            sp.face.setLocalScale(PIECE_SIZE * p.faceDir, 1, PIECE_SIZE);
            if (sp.face.render!.material !== this.plainMat('skin_' + p.skin + '_' + p.face)) {
                sp.face.render!.material = this.plainMat('skin_' + p.skin + '_' + p.face);
            }
            sp.target.enabled = p.canBeSelected;
            if (p.canBeSelected) {
                const pulse = (1 + .26 * Math.sin(t * 6.26));
                const size = Math.max(.005, Math.pow((.5 / k) / .005, .8) * .005) * pulse * 2;
                sp.target.setLocalScale(size, 1, size);
                sp.target.setLocalPosition(p.x, depth + .002, p.y - .3);
                sp.target.setLocalEulerAngles(0, (t + p.id) * RAD, 0);
            }
        }
    }
}

export function hexRGB(hex: string): [number, number, number] {
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function uiQuadMat(r: Renderer, key: keyof typeof UIQ, tint = '#ffffff', alpha = 1) {
    return r.atlasMat('ui', UIQ[key], tint, alpha);
}

export type { SkinFace, Player };