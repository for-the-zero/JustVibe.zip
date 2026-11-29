// UI 层管理：把 #ui 根节点拆成若干按 z-index 堆叠的命名层。
// 同一层内互斥（页面切换），不同层可重叠（弹窗覆盖在游戏页面之上）。
// 显示/隐藏只切换 display，不销毁 DOM，便于复用与状态保留。
export class UILayer {
    private root: HTMLElement;
    private layers = new Map<string, HTMLElement>();

    constructor(root: HTMLElement) {
        this.root = root;
    }

    /** 获取或创建名为 name、z-index 为 zIndex 的层容器。overlay 层需 pointer-events:auto 才能点击按钮。 */
    layer(name: string, zIndex: number, pointerEvents: 'auto' | 'none' = 'none'): HTMLElement {
        let el = this.layers.get(name);
        if (!el) {
            el = document.createElement('div');
            el.style.cssText = `position:absolute;inset:0;pointer-events:${pointerEvents};z-index:${zIndex};display:none`;
            this.root.appendChild(el);
            this.layers.set(name, el);
        }
        return el;
    }

    show(name: string) {
        const el = this.layers.get(name);
        if (el) el.style.display = '';
    }

    hide(name: string) {
        const el = this.layers.get(name);
        if (el) el.style.display = 'none';
    }

    hideAll() {
        for (const el of this.layers.values()) el.style.display = 'none';
    }

    clear(name: string) {
        const el = this.layers.get(name);
        if (el) el.textContent = '';
    }

    /** 显示某页面层，隐藏其它页面层（用于标题/选地图/选角色等互斥页面）。 */
    showPage(name: string) {
        this.hideAll();
        this.show(name);
    }
}
