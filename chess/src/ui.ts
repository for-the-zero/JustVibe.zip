import { C, DESIGN_H, DESIGN_W, LANG } from './const';
import type { Game, PopText } from './game';
import type { WorldText } from './map';

const measurer = document.createElement('canvas').getContext('2d')!;

// original measures cell texts at font 40 and scales by k = 0.65/max(w,h)
function size40(s: string): [number, number] {
    measurer.font = '40px XiaolaiSC';
    const lines = s.split('\n');
    let w = 0;
    for (const l of lines) w = Math.max(w, measurer.measureText(l).width);
    return [w, 40 * lines.length];
}

interface TextNode { el: HTMLElement, x: number, y: number, k: number, rot: number }

export class Ui {
    private textNodes: TextNode[] = [];
    private popEls = new Map<PopText, HTMLElement>();
    private tagEls = new Map<number, HTMLElement>();
    private diceEls = new Map<number, HTMLElement>();
    private numEls = new Map<number, HTMLElement>();
    private badgeEls = new Map<number, HTMLElement>();
    private banner!: HTMLElement;
    private turnHint!: HTMLElement;
    private turnHintTimer = 0;
    private toastTimer = 0;

    constructor(private world: HTMLElement, private screen: HTMLElement, private toastEl: HTMLElement) {}

    setWorldVisible(v: boolean) {
        this.world.style.display = v ? '' : 'none';
    }

    // world coords (original, y down) -> design px
    private px(g: Game, x: number, y: number): [number, number] {
        return [DESIGN_W / 2 + (x - g.cam.x) * g.cam.k, DESIGN_H / 2 + (y - g.cam.y) * g.cam.k];
    }

    private place(el: HTMLElement, g: Game, x: number, y: number, fontPx: number, rot = 0) {
        const [sx, sy] = this.px(g, x, y);
        el.style.left = sx + 'px';
        el.style.top = sy + 'px';
        el.style.fontSize = fontPx * g.cam.k + 'px';
        el.style.transform = `translate(-50%,-50%) rotate(${rot}rad)`;
    }

    build(g: Game) {
        this.world.textContent = '';
        this.screen.textContent = '';
        this.textNodes = []; this.popEls.clear(); this.tagEls.clear();
        this.diceEls.clear(); this.numEls.clear(); this.badgeEls.clear();

        for (const t of g.map.texts as WorldText[]) {
            const el = document.createElement('div');
            el.className = 't stroked';
            el.textContent = t.text;
            el.style.color = t.color;
            this.world.appendChild(el);
            const [w, h] = size40(t.text);
            this.textNodes.push({ el, x: t.x, y: t.y, k: 0.65 / Math.max(w, h), rot: t.rot });
        }

        for (const p of g.players) {
            const tag = document.createElement('div');
            tag.className = 't';
            tag.textContent = p.name;
            this.world.appendChild(tag);
            this.tagEls.set(p.id, tag);

            const dice = document.createElement('div');
            dice.style.cssText = 'position:absolute;pointer-events:none';
            this.world.appendChild(dice);
            const num = document.createElement('div');
            num.className = 't';
            dice.appendChild(num);
            this.diceEls.set(p.id, dice);
            this.numEls.set(p.id, num);

            const badge = document.createElement('div');
            badge.className = 't';
            this.world.appendChild(badge);
            this.badgeEls.set(p.id, badge);
        }

        this.banner = document.createElement('div');
        this.banner.className = 't stroked-inv';
        this.banner.textContent = LANG.play_choosePlayer;
        this.banner.style.cssText += ';left:500px;top:40px;color:#101010;display:none';
        this.screen.appendChild(this.banner);

        this.turnHint = document.createElement('div');
        this.turnHint.className = 't stroked-inv';
        this.turnHint.textContent = '';
        this.turnHint.style.cssText = 'right:40px;top:30px;color:#101010;font-size:26px;opacity:0;pointer-events:none';
        this.screen.appendChild(this.turnHint);
    }

    showTurnHint(name: string) {
        this.turnHint.textContent = `当前回合：${name}`;
        this.turnHintTimer = 2;
        this.turnHint.style.opacity = '1';
    }

    /** 移除指定 id 玩家的名字/骰子/徽章 DOM 元素（用于玩家离线后清理，避免名字悬浮） */
    removePlayer(id: number) {
        const tag = this.tagEls.get(id);
        if (tag) { tag.remove(); this.tagEls.delete(id); }
        const dice = this.diceEls.get(id);
        if (dice) { dice.remove(); this.diceEls.delete(id); }
        const num = this.numEls.get(id);
        if (num) { num.remove(); this.numEls.delete(id); }
        const badge = this.badgeEls.get(id);
        if (badge) { badge.remove(); this.badgeEls.delete(id); }
    }

    sync(g: Game, dt: number) {
        const ppu = g.cam.k;

        for (const n of this.textNodes) this.place(n.el, g, n.x, n.y, 40 * n.k, n.rot);

        // popTexts
        for (const pt of g.popTexts) {
            let el = this.popEls.get(pt);
            if (!el) {
                el = document.createElement('div');
                el.className = 't stroked';
                el.textContent = pt.text;
                el.style.color = C.D;
                this.world.appendChild(el);
                this.popEls.set(pt, el);
            }
            const rise = Math.pow(pt.t, 0.2);
            const [sx, sy] = this.px(g, pt.x, pt.y - rise);
            el.style.left = sx + 'px';
            el.style.top = sy + 'px';
            el.style.fontSize = 40 * pt.k * ppu + 'px';
            el.style.opacity = String(Math.min(pt.t / 0.2, 1) * Math.min((1 - pt.t) / 0.2, 1));
            el.style.transform = 'translate(-50%,-50%)';
        }
        for (const [pt, el] of this.popEls)
            if (!g.popTexts.includes(pt)) { el.remove(); this.popEls.delete(pt); }

        for (const p of g.players) {
            // name tag: rect (nameW+10)*.01 x (nameH+2)*.01 world, text 20px scale .01
            const tag = this.tagEls.get(p.id)!;
            const bob = Math.sin(g.bgTime + p.id) * 10 * p.size;
            this.place(tag, g, p.x, p.y - 0.626 + bob, 20 * 0.01);
            tag.style.background = 'rgba(0.3,0.3,0.3,.5)';
            tag.style.padding = `${2 * 0.01 * ppu}px ${10 * 0.01 * ppu}px`;
            tag.style.color = p.color;

            // dice: rect scale d.size*.626, border lw .042 (also scaled), number 60px scale .01
            const dice = this.diceEls.get(p.id)!, num = this.numEls.get(p.id)!;
            const d = p.dice;
            dice.style.display = d.animState === 'hide' ? 'none' : '';
            if (d.animState !== 'hide') {
                const s = d.size * 0.626;
                this.place(dice, g, p.x + d.x, p.y + d.y, 1);
                dice.style.width = s * ppu + 'px';
                dice.style.height = s * ppu + 'px';
                dice.style.background = p.color;
                dice.style.opacity = String(d.alpha);
                dice.style.border = `${0.042 * s * ppu}px solid #000`;
                dice.style.borderRadius = '6px';
                num.textContent = String(d.value);
                num.style.left = '50%'; num.style.top = '50%';
                num.style.color = C.D;
                num.style.fontSize = 60 * 0.01 * s * ppu + 'px';
                num.style.transform = 'translate(-50%,-50%)';
            }

            // step-remain badge at (+.4,-.5), box .4, text 60px scale .005
            const badge = this.badgeEls.get(p.id)!;
            const show = p.moving && p.stepRemain !== 0;
            badge.style.display = show ? '' : 'none';
            if (show) {
                this.place(badge, g, p.x + 0.4, p.y - 0.5, 60 * 0.005, 0.1 * Math.sin(g.bgTime * 6.75));
                badge.textContent = String(p.stepRemain);
                badge.style.cssText += ';width:0;height:0;border:0';
                badge.style.background = 'rgba(255,255,255,.9)';
                badge.style.boxShadow = `0 0 0 ${0.026 * ppu}px ${C.D}`;
                badge.style.color = C.D;
            }
        }

        this.banner.style.display = g.selectedPlayer === false ? '' : 'none';

        if (this.turnHintTimer > 0) {
            this.turnHintTimer -= dt;
            this.turnHint.style.opacity = String(Math.max(0, this.turnHintTimer / 2));
            if (this.turnHintTimer <= 0) this.turnHint.style.opacity = '0';
        }

        if (this.toastTimer > 0) {
            this.toastTimer -= dt;
            if (this.toastTimer <= 0) this.toastEl.style.opacity = '0';
        }
    }

    toast(msg: string, seconds = 2.5) {
        this.toastEl.textContent = msg;
        this.toastEl.style.opacity = '1';
        this.toastTimer = seconds;
    }
}