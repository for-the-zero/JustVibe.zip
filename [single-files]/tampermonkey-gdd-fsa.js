// ==UserScript==
// @name               GitHub Folder Downloader (FSA)
// @name:zh-CN         GitHub 文件夹下载器（FSA 版）
// @description        Download GitHub folders straight into a local directory via the File System Access API, with a settings panel.
// @description:zh-CN  通过 File System Access API 将 GitHub 文件夹直接下载到本地目录，含配置面板。
// @namespace          gfdd-fsa
// @version            1.0.0
// @match              *://github.com/*
// @run-at             document-idle
// @noframes
// @grant              GM.xmlHttpRequest
// @grant              unsafeWindow
// @license            MIT
// ==/UserScript==

(function () {
    'use strict';
    const LS_KEY = 'gfdd';
    const SEG_SIZE = 1024 * 1024;
    const gm_xhr = typeof GM !== 'undefined' && GM.xmlHttpRequest ? GM.xmlHttpRequest.bind(GM) : null;
    const page_win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    const SVG_DL = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16" class="octicon" fill="currentColor" aria-hidden="true"><path d="M2.75 14A1.75 1.75 0 0 1 1 12.25v-2.5a.75.75 0 0 1 1.5 0v2.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25v-2.5a.75.75 0 0 1 1.5 0v2.5A1.75 1.75 0 0 1 13.25 14Z"></path><path d="M7.25 7.689V2a.75.75 0 0 1 1.5 0v5.689l1.97-1.969a.749.749 0 1 1 1.06 1.06l-3.25 3.25a.749.749 0 0 1-1.06 0L4.22 6.78a.749.749 0 1 1 1.06-1.06l1.97 1.969Z"></path></svg>';

    var config = {
        src: 'github', // "jsdeliver"
        pit: '',
        ghurl: '',
        jsd_url: '',
        max_parallel_chunk: 4,
        max_parallel_file: 3,
        lang: undefined
    };
    try {
        if (localStorage.getItem(LS_KEY)) {
            config = Object.assign(config, JSON.parse(localStorage.getItem(LS_KEY)));
        };
    } catch (e) {
        console.error('[gfdd] load config failed', e);
    };
    function save_config() {
        try {
            localStorage.setItem(LS_KEY, JSON.stringify(config));
        } catch (e) {
            console.error('[gfdd] save config failed', e);
        };
    };
    function cur_lang() {
        if (config.lang === 'zh' || config.lang === 'en') return config.lang;
        return (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
    };
    function t(zh, en) {
        return cur_lang() === 'en' ? en : zh;
    };
    function clamp_num(v, min, max, fallback) {
        v = parseInt(v);
        return isNaN(v) ? fallback : Math.min(max, Math.max(min, v));
    };
    function fmt_size(b) {
        b = Math.max(0, Math.round(b || 0));
        const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
        let u = 0;
        while (b >= 1024 && u < units.length - 1) {
            b /= 1024;
            u++;
        };
        return (u === 0 ? b : (Math.round(b * 10) / 10).toString().replace(/\.0$/, '')) + ' ' + units[u];
    };
    function prefixed(base, url) {
        return (base || '').replace(/\/+$/, '') + url;
    };
    function enc_path(p) {
        return p.split('/').map(encodeURIComponent).join('/');
    };
    function dec_seg(s) {
        try {
            return decodeURIComponent(s);
        } catch (e) {
            return s;
        };
    };

    function compat_missing() {
        const miss = [];
        if ('isSecureContext' in window && !window.isSecureContext) miss.push('SecureContext');
        if (!('showDirectoryPicker' in page_win)) miss.push('showDirectoryPicker');
        if (typeof FileSystemDirectoryHandle !== 'undefined' && !('getFileHandle' in FileSystemDirectoryHandle.prototype)) miss.push('getFileHandle');
        if (typeof FileSystemFileHandle !== 'undefined' && !('createWritable' in FileSystemFileHandle.prototype)) miss.push('createWritable');
        if (!('Blob' in window)) miss.push('Blob');
        if (!('Promise' in window)) miss.push('Promise');
        if (!('requestAnimationFrame' in window)) miss.push('requestAnimationFrame');
        return miss;
    };
    const compat_list = compat_missing();
    const api_supported = compat_list.length === 0;
    if (!api_supported) console.warn('[gfdd] unsupported APIs:', compat_list.join(', '));

    // ---------- 网络层：GM XHR 适配器（绕开页面 CSP/CORS），无 GM 时退回原生 ----------
    function new_xhr() {
        if (!gm_xhr) return new XMLHttpRequest();
        const x = {
            status: 0, response: null, responseType: '',
            onload: null, onerror: null, onabort: null, ontimeout: null, onprogress: null
        };
        let method = 'GET', url = '', headers = {}, ctrl = null;
        x.open = (m, u) => { method = m; url = u; };
        x.setRequestHeader = (k, v) => { headers[k] = v; };
        x.send = () => {
            ctrl = gm_xhr({
                method: method,
                url: url,
                headers: headers,
                responseType: x.responseType === 'arraybuffer' ? 'arraybuffer' : 'text',
                onload: (r) => { x.status = r.status; x.response = r.response; if (x.onload) x.onload(); },
                onerror: () => { if (x.onerror) x.onerror(); },
                onabort: () => { if (x.onabort) x.onabort(); },
                ontimeout: () => { if (x.ontimeout) x.ontimeout(); },
                onprogress: (e) => { if (x.onprogress) x.onprogress(e); }
            });
        };
        x.abort = () => { if (ctrl && ctrl.abort) ctrl.abort(); };
        return x;
    };
    function http_json(url, github) {
        const headers = {};
        if (github && config.pit && !config.ghurl) {
            headers.Authorization = 'Bearer ' + config.pit;
            headers.Accept = 'application/vnd.github+json';
        };
        if (gm_xhr) {
            return new Promise((resolve, reject) => {
                gm_xhr({
                    method: 'GET', url: url, headers: headers, timeout: 30000,
                    onload: (r) => {
                        if (r.status >= 200 && r.status < 300) {
                            try { resolve(JSON.parse(r.responseText)); } catch (e) { reject(e); };
                        } else {
                            reject(new Error('HTTP ' + r.status));
                        };
                    },
                    onerror: () => reject(new Error('Network error')),
                    ontimeout: () => reject(new Error('Timeout'))
                });
            });
        };
        return fetch(url, { headers: headers }).then(r => {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.json();
        });
    };

    // ---------- 状态 ----------
    var is_downloading = false;
    var listing = false;
    var cancel_flag = false;
    var file_list = [];
    var selected_files = [];
    var selected_total_bytes = 0;
    var downloaded_files = [];
    var downloaded_bytes = {
        last_frame_bytes: 0,
        current_frame_bytes: 0,
        frame_delta_bytes: 0,
        last_frame_ts: 0,
        speed: 0
    };
    var dl_threads = [];
    var repo_info = null;
    var file_cb = {};
    var used_file_paths = new Set();
    var toast_timer = 0;

    // ---------- 面板 UI（挂在 <html> 下，Turbo 换页不丢） ----------
    const CSS = `
.gfdd-overlay{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;}
.gfdd-overlay[hidden]{display:none;}
.gfdd-panel{display:flex;flex-direction:column;width:min(720px,94vw);max-height:86vh;padding:14px 16px;gap:10px;border-radius:12px;border:1px solid var(--borderColor-default,#d1d9e0);background:var(--bgColor-default,#fff);color:var(--fgColor-default,#1f2328);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;box-shadow:0 16px 48px rgba(0,0,0,.3);}
.gfdd-head{display:flex;align-items:center;gap:6px;font-size:15px;}
.gfdd-flex{flex:1;}
.gfdd-icon{border:0;background:none;color:var(--fgColor-muted,#59636e);cursor:pointer;padding:4px 8px;border-radius:6px;font-size:14px;}
.gfdd-icon:hover{background:var(--bgColor-muted,#f6f8fa);}
.gfdd-icon:disabled{opacity:.4;cursor:default;}
.gfdd-warn{padding:8px 10px;border-radius:8px;background:var(--bgColor-attention-muted,#fff8c5);color:var(--fgColor-attention,#9a6700);border:1px solid var(--borderColor-attention-muted,#d4a72c66);}
.gfdd-bar{display:flex;gap:8px;}
.gfdd-url{flex:1;min-width:0;padding:6px 10px;border-radius:6px;border:1px solid var(--borderColor-default,#d1d9e0);background:var(--bgColor-default,#fff);color:inherit;font:inherit;}
.gfdd-btn{padding:6px 14px;border-radius:6px;border:1px solid var(--borderColor-default,#d1d9e0);background:var(--bgColor-muted,#f6f8fa);color:inherit;cursor:pointer;font:inherit;white-space:nowrap;}
.gfdd-btn:hover:not(:disabled){filter:brightness(.96);}
.gfdd-btn:disabled{opacity:.5;cursor:default;}
.gfdd-primary{background:var(--button-primary-bgColor-rest,#1f883d);border-color:transparent;color:#fff;}
.gfdd-danger{background:var(--button-danger-bgColor-rest,#cf222e)!important;border-color:transparent!important;color:#fff!important;}
.gfdd-settings{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--borderColor-default,#d1d9e0);border-radius:8px;background:var(--bgColor-muted,#f6f8fa);}
.gfdd-settings[hidden]{display:none;}
.gfdd-row{display:flex;align-items:center;gap:10px;}
.gfdd-row>label:first-child{width:130px;flex:none;color:var(--fgColor-muted,#59636e);}
.gfdd-row input[type=text],.gfdd-row input[type=password]{flex:1;min-width:0;padding:4px 8px;border-radius:6px;border:1px solid var(--borderColor-default,#d1d9e0);background:var(--bgColor-default,#fff);color:inherit;font:inherit;}
.gfdd-row input[type=range]{flex:1;}
.gfdd-radio{display:flex;align-items:center;gap:4px;cursor:pointer;}
.gfdd-val{width:28px;text-align:right;color:var(--fgColor-muted,#59636e);}
.gfdd-hint{margin:0;font-size:12px;color:var(--fgColor-muted,#59636e);}
.gfdd-tree{flex:1;overflow:auto;min-height:120px;border:1px solid var(--borderColor-default,#d1d9e0);border-radius:8px;padding:8px;}
.gfdd-tree details{margin:0;}
.gfdd-tree summary{cursor:pointer;display:flex;align-items:center;gap:6px;padding:2px 4px;border-radius:6px;list-style-position:outside;}
.gfdd-tree summary:hover{background:var(--bgColor-muted,#f6f8fa);}
.gfdd-children{padding-left:1.2rem;}
.gfdd-file{display:flex;align-items:center;gap:6px;padding:2px 4px;border-radius:6px;}
.gfdd-file:hover{background:var(--bgColor-muted,#f6f8fa);}
.gfdd-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.gfdd-size{margin-left:auto;flex:none;font-size:12px;color:var(--fgColor-muted,#59636e);}
.gfdd-fprog{width:64px;flex:none;height:6px;}
.gfdd-fprog[hidden]{display:none;}
.gfdd-tree input[type=checkbox]{flex:none;margin:0;}
.gfdd-progress{display:flex;flex-direction:column;gap:4px;}
.gfdd-progress[hidden]{display:none;}
.gfdd-total{width:100%;height:8px;}
.gfdd-stats{display:flex;gap:14px;font-size:12px;color:var(--fgColor-muted,#59636e);}
.gfdd-speed{margin-left:auto;}
.gfdd-foot{display:flex;align-items:center;gap:8px;}
.gfdd-status{font-size:12px;color:var(--fgColor-muted,#59636e);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.gfdd-toast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:100000;max-width:80vw;padding:10px 18px;border-radius:8px;background:#24292f;color:#fff;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.35);}
.gfdd-toast[hidden]{display:none;}
.gfdd-toolbar-btn{display:inline-flex;align-items:center;justify-content:center;}
.gfdd-menu-btn{display:block;width:100%;text-align:left;padding:6px 16px;border:0;background:none;color:var(--fgColor-default,#1f2328);font:inherit;cursor:pointer;}
.gfdd-menu-btn:hover{background:var(--item-hover-bgColor,var(--bgColor-muted,#f6f8fa));}
`;
    const PANEL_HTML = `
<div class="gfdd-overlay" hidden>
    <div class="gfdd-panel" role="dialog" aria-modal="true">
        <div class="gfdd-head">
            <strong data-zh="GitHub 文件夹下载器" data-en="GitHub Folder Downloader"></strong>
            <span class="gfdd-flex"></span>
            <button type="button" class="gfdd-icon gfdd-lang" title="中文 / English">文/A</button>
            <button type="button" class="gfdd-icon gfdd-set" data-zh-title="设置" data-en-title="Settings">⚙</button>
            <button type="button" class="gfdd-icon gfdd-close" data-zh-title="关闭" data-en-title="Close">✕</button>
        </div>
        <div class="gfdd-warn" hidden></div>
        <div class="gfdd-bar">
            <input class="gfdd-url" type="text" spellcheck="false" data-zh-ph="粘贴仓库 / 目录 / 文件链接，或 owner/repo" data-en-ph="Paste repo / folder / file URL, or owner/repo">
            <button type="button" class="gfdd-btn gfdd-list" data-zh="列出文件" data-en="List files"></button>
        </div>
        <div class="gfdd-settings" hidden>
            <div class="gfdd-row">
                <label data-zh="下载源" data-en="Source"></label>
                <label class="gfdd-radio"><input type="radio" name="gfdd-src" value="github"> GitHub</label>
                <label class="gfdd-radio"><input type="radio" name="gfdd-src" value="jsdeliver"> jsDelivr</label>
            </div>
            <div class="gfdd-row gfdd-gh">
                <label>GitHub Token</label>
                <input class="gfdd-pit" type="password" placeholder="ghp_… / github_pat_…">
            </div>
            <div class="gfdd-row gfdd-gh">
                <label data-zh="GitHub 代理前缀" data-en="GitHub proxy prefix"></label>
                <input class="gfdd-ghurl" type="text" spellcheck="false" placeholder="https://gh-proxy.example/">
            </div>
            <div class="gfdd-row gfdd-jsd">
                <label data-zh="jsDelivr 前缀" data-en="jsDelivr prefix"></label>
                <input class="gfdd-jsdurl" type="text" spellcheck="false" placeholder="https://jsd.example.com/">
            </div>
            <div class="gfdd-row">
                <label data-zh="单文件分块并发" data-en="Chunks per file"></label>
                <input class="gfdd-chunk" type="range" min="1" max="64" step="1">
                <span class="gfdd-chunk-v gfdd-val"></span>
            </div>
            <div class="gfdd-row">
                <label data-zh="同时下载文件数" data-en="Parallel files"></label>
                <input class="gfdd-file" type="range" min="1" max="10" step="1">
                <span class="gfdd-file-v gfdd-val"></span>
            </div>
            <div class="gfdd-row">
                <span class="gfdd-flex"></span>
                <button type="button" class="gfdd-btn gfdd-save" data-zh="保存配置" data-en="Save settings"></button>
            </div>
            <p class="gfdd-hint" data-zh="Token 仅存于本机 localStorage，用于提升 API 限额与访问私有仓库；填写代理前缀后不会向代理发送 Token。下载会覆盖所选目录中的同名文件。" data-en="Token is stored only in local localStorage for higher API limits and private repos; it is never sent when a proxy prefix is set. Same-name files in the picked directory are overwritten."></p>
        </div>
        <div class="gfdd-tree"></div>
        <div class="gfdd-progress" hidden>
            <progress class="gfdd-total" max="100" value="0"></progress>
            <div class="gfdd-stats">
                <span class="gfdd-count"></span>
                <span class="gfdd-size"></span>
                <span class="gfdd-speed"></span>
            </div>
        </div>
        <div class="gfdd-foot">
            <span class="gfdd-status"></span>
            <span class="gfdd-flex"></span>
            <button type="button" class="gfdd-btn gfdd-primary gfdd-dl" disabled data-zh="下载到文件夹…" data-en="Download to folder…"></button>
        </div>
    </div>
</div>
<div class="gfdd-toast" hidden></div>`;

    const style_el = document.createElement('style');
    style_el.textContent = CSS;
    document.documentElement.appendChild(style_el);
    const root = document.createElement('div');
    root.className = 'gfdd-root';
    root.innerHTML = PANEL_HTML;
    document.documentElement.appendChild(root);
    const q = (s) => root.querySelector(s);
    const ui = {
        overlay: q('.gfdd-overlay'), warn: q('.gfdd-warn'), url: q('.gfdd-url'), list: q('.gfdd-list'),
        settings: q('.gfdd-settings'), pit: q('.gfdd-pit'), ghurl: q('.gfdd-ghurl'), jsdurl: q('.gfdd-jsdurl'),
        chunk: q('.gfdd-chunk'), chunk_v: q('.gfdd-chunk-v'), file: q('.gfdd-file'), file_v: q('.gfdd-file-v'),
        save: q('.gfdd-save'), tree: q('.gfdd-tree'), prog: q('.gfdd-progress'), total: q('.gfdd-total'),
        count: q('.gfdd-count'), size: q('.gfdd-size'), speed: q('.gfdd-speed'), status: q('.gfdd-status'),
        dl: q('.gfdd-dl'), lang: q('.gfdd-lang'), set: q('.gfdd-set'), close: q('.gfdd-close'), toast: q('.gfdd-toast')
    };

    function snack_raw(msg) {
        ui.toast.textContent = msg;
        ui.toast.hidden = false;
        clearTimeout(toast_timer);
        toast_timer = setTimeout(() => { ui.toast.hidden = true; }, 10000);
    };
    function snack(zh, en) {
        snack_raw(t(zh, en));
    };
    function update_dl_btn() {
        if (is_downloading) {
            ui.dl.textContent = t('取消', 'Cancel');
            ui.dl.classList.add('gfdd-danger');
            ui.dl.disabled = false;
            return;
        };
        ui.dl.classList.remove('gfdd-danger');
        ui.dl.textContent = t(ui.dl.dataset.zh, ui.dl.dataset.en);
        ui.dl.disabled = !Object.values(file_cb).some(cb => cb.checked);
    };
    function update_status() {
        if (repo_info && file_list.length) {
            const total = file_list.reduce((s, f) => s + f.size, 0);
            ui.status.textContent = repo_info.owner + '/' + repo_info.repo + '@' + repo_info.branch + ' · ' + file_list.length + t(' 个文件', ' files') + ' · ' + fmt_size(total);
        } else {
            ui.status.textContent = '';
        };
    };
    function apply_lang() {
        root.querySelectorAll('[data-zh]').forEach(el => { el.textContent = t(el.dataset.zh, el.dataset.en); });
        root.querySelectorAll('[data-zh-ph]').forEach(el => { el.placeholder = t(el.dataset.zhPh, el.dataset.enPh); });
        root.querySelectorAll('[data-zh-title]').forEach(el => { el.title = t(el.dataset.zhTitle, el.dataset.enTitle); });
        document.querySelectorAll('.gfdd-toolbar-btn').forEach(b => {
            const label = t('下载文件夹', 'Download folder');
            b.title = label;
            b.setAttribute('aria-label', label);
        });
        update_dl_btn();
        update_status();
    };
    function src_visibility() {
        const src = (root.querySelector('input[name=gfdd-src]:checked') || {}).value || 'github';
        const gh = src === 'github';
        root.querySelectorAll('.gfdd-gh').forEach(el => { el.style.display = gh ? '' : 'none'; });
        root.querySelectorAll('.gfdd-jsd').forEach(el => { el.style.display = gh ? 'none' : ''; });
    };
    function apply_config_ui() {
        ui.pit.value = config.pit || '';
        ui.ghurl.value = config.ghurl || '';
        ui.jsdurl.value = config.jsd_url || '';
        (root.querySelector('input[name=gfdd-src][value=' + (config.src === 'jsdeliver' ? 'jsdeliver' : 'github') + ']') || {}).checked = true;
        ui.chunk.value = clamp_num(config.max_parallel_chunk, 1, 64, 4);
        ui.chunk_v.textContent = ui.chunk.value;
        ui.file.value = clamp_num(config.max_parallel_file, 1, 10, 3);
        ui.file_v.textContent = ui.file.value;
        src_visibility();
    };

    // ---------- 目录树渲染与三态勾选 ----------
    function folder_sync(det) {
        const cb = det.querySelector(':scope > summary > input[type=checkbox]');
        const boxes = [...det.querySelectorAll('.gfdd-children input[type=checkbox]')];
        if (!cb || !boxes.length) return;
        const n = boxes.filter(b => b.checked).length;
        cb.checked = n === boxes.length;
        cb.indeterminate = n > 0 && n < boxes.length;
    };
    function sync_up(el) {
        let p = el.parentElement;
        while (p && p !== ui.tree) {
            if (p.tagName === 'DETAILS' && p.classList.contains('gfdd-folder')) folder_sync(p);
            p = p.parentElement;
        };
    };
    function render_file(f) {
        const row = document.createElement('div');
        row.className = 'gfdd-file';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        row.appendChild(cb);
        file_cb[f.path] = cb;
        const name = document.createElement('span');
        name.className = 'gfdd-name';
        name.textContent = f.rel.split('/').pop();
        name.title = f.rel;
        row.appendChild(name);
        const prog = document.createElement('progress');
        prog.className = 'gfdd-fprog';
        prog.max = 100;
        prog.value = 0;
        prog.hidden = true;
        row.appendChild(prog);
        const size = document.createElement('span');
        size.className = 'gfdd-size';
        size.textContent = fmt_size(f.size);
        row.appendChild(size);
        return { el: row, bytes: f.size };
    };
    function render_folder(name, node, open) {
        const det = document.createElement('details');
        det.className = 'gfdd-folder';
        det.open = open;
        const sum = document.createElement('summary');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        sum.appendChild(cb);
        const label = document.createElement('span');
        label.className = 'gfdd-name';
        label.textContent = name;
        sum.appendChild(label);
        const size = document.createElement('span');
        size.className = 'gfdd-size';
        sum.appendChild(size);
        det.appendChild(sum);
        const box = document.createElement('div');
        box.className = 'gfdd-children';
        let bytes = 0;
        for (const [dname, child] of [...node.folders].sort((a, b) => a[0].localeCompare(b[0]))) {
            const r = render_folder(dname, child, false);
            bytes += r.bytes;
            box.appendChild(r.el);
        };
        for (const f of [...node.files].sort((a, b) => a.rel.localeCompare(b.rel))) {
            const r = render_file(f);
            bytes += r.bytes;
            box.appendChild(r.el);
        };
        size.textContent = fmt_size(bytes);
        det.appendChild(box);
        return { el: det, bytes: bytes };
    };
    function gen_dirlist() {
        ui.tree.innerHTML = '';
        file_cb = {};
        const tree = { folders: new Map(), files: [] };
        for (const f of file_list) {
            let node = tree;
            for (const dir of f.rel.split('/').slice(0, -1)) {
                if (!node.folders.has(dir)) node.folders.set(dir, { folders: new Map(), files: [] });
                node = node.folders.get(dir);
            };
            node.files.push(f);
        };
        const root_label = repo_info.file ? repo_info.file.split('/').pop() : (repo_info.subpath ? repo_info.subpath.split('/').pop() : repo_info.owner + '/' + repo_info.repo);
        ui.tree.appendChild(render_folder(root_label, tree, true).el);
        ui.tree.querySelectorAll('details.gfdd-folder').forEach(folder_sync);
        update_dl_btn();
        update_status();
    };
    ui.tree.addEventListener('change', (e) => {
        const cb = e.target;
        if (cb.type !== 'checkbox') return;
        if (cb.parentElement.tagName === 'SUMMARY') {
            const det = cb.closest('details.gfdd-folder');
            det.querySelectorAll('.gfdd-children input[type=checkbox]').forEach(b => { b.checked = cb.checked; b.indeterminate = false; });
            cb.indeterminate = false;
            sync_up(det);
        } else {
            sync_up(cb.parentElement);
        };
        update_dl_btn();
    });
    ui.tree.addEventListener('click', (e) => {
        // shortcut: 阻止 checkbox 点击冒泡到 summary，避免误触折叠
        if (e.target.type === 'checkbox') e.stopPropagation();
    });

    // ---------- URL 解析与目录列表 ----------
    function parse_url(raw) {
        raw = (raw || '').trim().split(/[?#]/)[0];
        let m = raw.match(/^https?:\/\/raw\.githubusercontent\.com\/([^/\s]+)\/([^/\s]+)\/(.+)$/i);
        if (m) return { owner: m[1], repo: m[2], kind: 'blob', segs: m[3].split('/').filter(Boolean).map(dec_seg) };
        m = raw.match(/^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/(.*))?$/i);
        if (m) {
            const rest = (m[3] || '').split('/').filter(Boolean).map(dec_seg);
            if (!rest.length) return { owner: m[1], repo: m[2], kind: 'repo', segs: [] };
            if (rest[0] === 'tree' && rest.length > 1) return { owner: m[1], repo: m[2], kind: 'tree', segs: rest.slice(1) };
            if (rest[0] === 'blob' && rest.length > 2) return { owner: m[1], repo: m[2], kind: 'blob', segs: rest.slice(1) };
            return null;
        };
        m = raw.match(/^([^/\s]+)\/([^/\s]+?)(?:\.git)?$/);
        if (m) return { owner: m[1], repo: m[2], kind: 'repo', segs: [] };
        return null;
    };
    function match_sub(f, info) {
        if (info.file) return f.path === info.file;
        return !info.subpath || f.path.startsWith(info.subpath + '/');
    };
    function rel_path(p, info) {
        if (info.file) return p.split('/').pop();
        return info.subpath ? p.slice(info.subpath.length + 1) : p;
    };
    function walk_jsd(nodes, prefix, out) {
        for (const n of nodes || []) {
            const p = prefix ? prefix + '/' + n.name : n.name;
            if (n.type === 'directory') {
                walk_jsd(n.files, p, out);
            } else {
                out.push({ path: p, size: n.size || 0 });
            };
        };
    };
    async function gh_ref_sha(owner, repo, name) {
        const base = 'https://api.github.com/repos/' + owner + '/' + repo + '/git/';
        let ref;
        try {
            ref = await http_json(prefixed(config.ghurl, base + 'ref/heads/' + enc_path(name)), true);
        } catch (e) {
            if (!/404/.test(e.message)) throw e;
            ref = await http_json(prefixed(config.ghurl, base + 'ref/tags/' + enc_path(name)), true);
        };
        let obj = ref.object;
        if (obj.type === 'tag') {
            const tag = await http_json(prefixed(config.ghurl, base + 'tags/' + obj.sha), true);
            obj = tag.object;
        };
        return obj.sha;
    };
    // shortcut: 分支名可含斜杠，从短到长试探 ref，命中后剩余段作为路径；raw 下载用 SHA 固定，避免歧义
    async function resolve_gh(info) {
        for (let i = 1; i <= info.segs.length; i++) {
            if (info.kind === 'blob' && i === info.segs.length) break;
            const name = info.segs.slice(0, i).join('/');
            let sha;
            try {
                sha = await gh_ref_sha(info.owner, info.repo, name);
            } catch (e) {
                if (/404/.test(e.message) && i < info.segs.length) continue;
                throw e;
            };
            info.branch = name;
            info.sha = sha;
            const rest = info.segs.slice(i);
            if (info.kind === 'blob') info.file = rest.join('/');
            else info.subpath = rest.join('/');
            return;
        };
        throw new Error(t('无法解析分支或路径', 'Cannot resolve branch or path'));
    };
    async function get_dirlist() {
        if (is_downloading || listing) return;
        const info = parse_url(ui.url.value);
        if (!info) {
            snack('链接格式不正确，请粘贴 github.com 仓库 / 目录 / 文件链接', 'Invalid URL, paste a github.com repo / folder / file link');
            return;
        };
        listing = true;
        ui.list.disabled = true;
        ui.tree.innerHTML = '';
        file_cb = {};
        repo_info = null;
        file_list = [];
        update_dl_btn();
        update_status();
        try {
            let files = [];
            const src = config.src === 'jsdeliver' ? 'jsdeliver' : 'github';
            if (src === 'jsdeliver') {
                info.branch = info.segs[0] || 'HEAD';
                const rest = info.segs.slice(1);
                if (info.kind === 'blob') info.file = rest.join('/');
                else info.subpath = rest.join('/');
                const data = await http_json(prefixed(config.jsd_url, 'https://data.jsdelivr.com/v1/packages/gh/' + info.owner + '/' + info.repo + '@' + encodeURIComponent(info.branch)), false);
                walk_jsd(Array.isArray(data) ? data : data.files, '', files);
            } else {
                if (!info.segs.length) {
                    const repo = await http_json(prefixed(config.ghurl, 'https://api.github.com/repos/' + info.owner + '/' + info.repo), true);
                    info.segs = [repo.default_branch];
                };
                await resolve_gh(info);
                const data = await http_json(prefixed(config.ghurl, 'https://api.github.com/repos/' + info.owner + '/' + info.repo + '/git/trees/' + info.sha + '?recursive=1'), true);
                files = data.tree.filter(x => x.type === 'blob').map(x => ({ path: x.path, size: x.size || 0 }));
                if (data.truncated) {
                    console.warn('[gfdd] directory listing truncated');
                    snack('目录过大，结果可能不完整', 'Directory too large, results may be incomplete');
                };
            };
            info.src = src;
            repo_info = info;
            file_list = files.filter(f => match_sub(f, info)).map(f => ({ path: f.path, rel: rel_path(f.path, info), size: f.size }));
            if (!file_list.length) snack('该目录下没有文件', 'No files in this directory');
            gen_dirlist();
        } catch (e) {
            console.error('[gfdd] get_dirlist failed', e);
            snack('获取目录列表失败：' + e.message, 'Failed to get directory list: ' + e.message);
        } finally {
            listing = false;
            ui.list.disabled = false;
        };
    };

    // ---------- 下载引擎（分块 Range + 重试 + 200 全量回退） ----------
    function file_url(f) {
        if (repo_info.src === 'jsdeliver') {
            return prefixed(config.jsd_url, 'https://cdn.jsdelivr.net/gh/' + repo_info.owner + '/' + repo_info.repo + '@' + encodeURIComponent(repo_info.branch || 'HEAD') + '/' + enc_path(f.path));
        };
        return prefixed(config.ghurl, 'https://raw.githubusercontent.com/' + repo_info.owner + '/' + repo_info.repo + '/' + (repo_info.sha || enc_path(repo_info.branch)) + '/' + enc_path(f.path));
    };
    function add_bytes(task, d) {
        downloaded_bytes.frame_delta_bytes += d;
        downloaded_bytes.current_frame_bytes += d;
        task.received += d;
    };
    function dl_chunk(task, seg) {
        return new Promise((resolve, reject) => {
            const attempt = (n) => {
                if (task.failed) {
                    reject(new Error('Aborted'));
                    return;
                };
                if (task.body) {
                    resolve(task.body.slice(seg.start, seg.end + 1));
                    return;
                };
                const xhr = new_xhr();
                task.xhrs.add(xhr);
                xhr.open('GET', task.url);
                if (seg.start > 0 || seg.end < task.size - 1) {
                    xhr.setRequestHeader('Range', 'bytes=' + seg.start + '-' + seg.end);
                };
                if (repo_info.src === 'github' && config.pit && !config.ghurl) {
                    xhr.setRequestHeader('Authorization', 'Bearer ' + config.pit);
                };
                xhr.responseType = 'arraybuffer';
                xhr.onprogress = (e) => {
                    if (task.body || task.failed) return;
                    const d = (e.loaded || 0) - seg.loaded;
                    if (d > 0) {
                        seg.loaded = e.loaded;
                        add_bytes(task, d);
                    };
                };
                const fail = () => {
                    task.xhrs.delete(xhr);
                    if (task.body) {
                        resolve(task.body.slice(seg.start, seg.end + 1));
                        return;
                    };
                    if (n <= 3 && !task.failed) {
                        add_bytes(task, -seg.loaded);
                        seg.loaded = 0;
                        setTimeout(() => attempt(n + 1), 300 * n);
                    } else {
                        console.error('[gfdd] chunk download failed:', task.rel, 'status', xhr.status, 'attempt', n);
                        task.failed = true;
                        for (const x of [...task.xhrs]) x.abort();
                        reject(new Error(t('下载失败：' + task.rel, 'Download failed: ' + task.rel)));
                    };
                };
                xhr.onerror = fail;
                xhr.ontimeout = fail;
                xhr.onabort = () => {
                    task.xhrs.delete(xhr);
                    if (task.body) {
                        resolve(task.body.slice(seg.start, seg.end + 1));
                    } else {
                        reject(new Error('Aborted'));
                    };
                };
                xhr.onload = () => {
                    task.xhrs.delete(xhr);
                    const data = xhr.response;
                    if (xhr.status === 200 && (seg.start > 0 || seg.end < task.size - 1) && !task.body) {
                        // shortcut: 服务器无视 Range 返回 200 全量，直接复用整个 body 并撤销其他分块
                        task.body = data;
                        let others = 0;
                        for (const s of task.segs) {
                            if (s !== seg) {
                                others += s.loaded;
                                s.loaded = 0;
                            };
                        };
                        if (others) add_bytes(task, -others);
                        add_bytes(task, task.size - seg.loaded);
                        seg.loaded = task.size;
                        for (const x of [...task.xhrs]) x.abort();
                        resolve(data.slice(seg.start, seg.end + 1));
                        return;
                    };
                    if ((xhr.status === 200 || xhr.status === 206) && data) {
                        add_bytes(task, (xhr.status === 206 ? seg.len : data.byteLength) - seg.loaded);
                        seg.loaded = seg.len;
                        resolve(xhr.status === 206 ? data : data.slice(seg.start, seg.end + 1));
                    } else {
                        fail();
                    };
                };
                xhr.send();
            };
            attempt(1);
        });
    };
    async function dl_file(task) {
        const parts = new Array(task.segs.length);
        let next = 0;
        const worker = async () => {
            for (;;) {
                if (task.body) {
                    while (next < task.segs.length) {
                        const i = next++;
                        if (parts[i] === undefined) parts[i] = task.body.slice(task.segs[i].start, task.segs[i].end + 1);
                    };
                    return;
                };
                if (next >= task.segs.length) return;
                const i = next++;
                parts[i] = await dl_chunk(task, task.segs[i]);
            };
        };
        await Promise.all(Array.from({ length: Math.min(task.concurrency, task.segs.length) }, worker));
        return new Blob(parts);
    };
    function make_task(f) {
        const single = repo_info.src === 'jsdeliver';
        const segs = [];
        const seg_len = single ? f.size : SEG_SIZE;
        for (let s = 0; s < f.size; s += seg_len) {
            const e = Math.min(f.size - 1, s + seg_len - 1);
            segs.push({ start: s, end: e, len: e - s + 1, loaded: 0 });
        };
        const cb = file_cb[f.path];
        return {
            file: f,
            rel: f.rel,
            size: f.size,
            segs: segs,
            concurrency: single ? 1 : clamp_num(config.max_parallel_chunk, 1, 64, 1),
            xhrs: new Set(),
            body: null,
            received: 0,
            failed: false,
            url: file_url(f),
            cb: cb,
            prog: cb.parentElement.querySelector('progress')
        };
    };

    // ---------- File System Access 写盘 ----------
    function safe_name(name) {
        let s = String(name).replace(/[/\\:*?"<>|\u0000-\u001F\u007F-\u009F]/g, '_').replace(/^\s+/, '_').replace(/[.\s]+$/, '_');
        if (!s || s === '.' || s === '..') s = '_';
        if (/^(con|prn|aux|nul|conin\$|conout\$|com\d|lpt\d)$/i.test(s.split('.')[0].replace(/[\s.]+$/, ''))) s = '_' + s;
        const enc = new TextEncoder();
        if (enc.encode(s).length > 255) {
            let cut = '';
            let bytes = 0;
            for (const ch of s) {
                const n = enc.encode(ch).length;
                if (bytes + n > 255) break;
                cut += ch;
                bytes += n;
            };
            s = cut.replace(/[.\s]+$/, '_') || '_';
        };
        return s;
    };
    async function get_child_dir(parent, name, rel) {
        const cands = [...new Set([name, name + '_', name.replace(/\./g, '_')])];
        let last_err;
        for (const cand of cands) {
            try {
                return await parent.getDirectoryHandle(cand, { create: true });
            } catch (e) {
                last_err = e;
                console.error('[gfdd] create directory failed:', rel, 'as', JSON.stringify(cand), e);
            };
        };
        throw last_err;
    };
    async function write_file(dir_handle, rel, blob) {
        const parts = rel.split('/').map(safe_name);
        let dir = dir_handle;
        for (const name of parts.slice(0, -1)) {
            dir = await get_child_dir(dir, name, rel);
        };
        const fname = parts[parts.length - 1];
        const dirkey = parts.slice(0, -1).join('/');
        // shortcut: Chromium 拒绝危险扩展名（如 .manifest），换名重试
        const cands = [...new Set([fname, fname + '_', fname.replace(/\./g, '_'), '_' + fname.replace(/\./g, '_')])];
        let last_err;
        for (const cand of cands) {
            const dot = cand.lastIndexOf('.');
            const stem = dot > 0 ? cand.slice(0, dot) : cand;
            const ext = dot > 0 ? cand.slice(dot) : '';
            let name2 = cand;
            let key = dirkey + '/' + name2;
            let i = 1;
            while (used_file_paths.has(key)) {
                name2 = stem + ' (' + i++ + ')' + ext;
                key = dirkey + '/' + name2;
            };
            try {
                const handle = await dir.getFileHandle(name2, { create: true });
                const writable = await handle.createWritable();
                try {
                    await writable.write(blob);
                    await writable.close();
                } catch (e) {
                    try { if (writable.abort) await writable.abort(); } catch (ignored) {};
                    throw e;
                };
                used_file_paths.add(key);
                return;
            } catch (e) {
                last_err = e;
                console.error('[gfdd] write failed:', rel, 'as', JSON.stringify(name2), e);
            };
        };
        throw last_err;
    };

    // ---------- 进度与总控 ----------
    function set_ui_disabled(on) {
        ui.tree.querySelectorAll('input[type=checkbox]').forEach(c => { c.disabled = on; });
        ui.url.disabled = on;
        ui.list.disabled = on;
        ui.close.disabled = on;
        ui.set.disabled = on;
        ui.settings.querySelectorAll('input, button').forEach(el => { el.disabled = on; });
    };
    function tick(now) {
        if (now - downloaded_bytes.last_frame_ts >= 1000) {
            const dt = now - downloaded_bytes.last_frame_ts;
            downloaded_bytes.speed = Math.max(0, downloaded_bytes.frame_delta_bytes) / dt * 1000;
            downloaded_bytes.last_frame_bytes = downloaded_bytes.current_frame_bytes;
            downloaded_bytes.frame_delta_bytes = 0;
            downloaded_bytes.last_frame_ts = now;
            ui.speed.textContent = fmt_size(downloaded_bytes.speed) + '/s';
        };
        ui.total.value = Math.min(100, Math.max(0, downloaded_bytes.current_frame_bytes / (selected_total_bytes || 1) * 100));
        ui.count.textContent = downloaded_files.length + ' / ' + dl_threads.length;
        ui.size.textContent = fmt_size(downloaded_bytes.current_frame_bytes) + ' / ' + fmt_size(selected_total_bytes);
        for (const tk of dl_threads) {
            if (tk.prog) tk.prog.value = tk.size ? Math.min(100, tk.received / tk.size * 100) : 100;
        };
        if (is_downloading) requestAnimationFrame(tick);
    };
    function do_cancel() {
        cancel_flag = true;
        for (const tk of dl_threads) {
            tk.failed = true;
            for (const x of [...tk.xhrs]) x.abort();
        };
    };
    async function dl_files() {
        if (is_downloading) {
            do_cancel();
            return;
        };
        if (!api_supported) {
            ui.warn.hidden = false;
            ui.warn.textContent = t('当前浏览器缺少：', 'Missing APIs: ') + compat_list.join(', ');
            snack_raw(t('你的浏览器不支持 File System Access API，缺少：' + compat_list.join(', '), 'Your browser lacks File System Access API support, missing: ' + compat_list.join(', ')));
            return;
        };
        selected_files = file_list.filter(f => file_cb[f.path] && file_cb[f.path].checked);
        if (!selected_files.length) {
            snack('请先选择文件', 'Select files first');
            return;
        };
        let dir;
        try {
            dir = await page_win.showDirectoryPicker();
        } catch (e) {
            if (e.name !== 'AbortError') {
                console.error('[gfdd] showDirectoryPicker failed', e);
                snack('无法打开目录选择器：' + e.message, 'Could not open directory picker: ' + e.message);
            };
            return;
        };
        is_downloading = true;
        cancel_flag = false;
        used_file_paths = new Set();
        downloaded_files = [];
        downloaded_bytes = {
            last_frame_bytes: 0,
            current_frame_bytes: 0,
            frame_delta_bytes: 0,
            last_frame_ts: performance.now(),
            speed: 0
        };
        dl_threads = selected_files.map(make_task);
        selected_total_bytes = dl_threads.reduce((s, tk) => s + tk.size, 0);
        set_ui_disabled(true);
        update_dl_btn();
        ui.prog.hidden = false;
        for (const tk of dl_threads) { if (tk.prog) tk.prog.hidden = false; };
        requestAnimationFrame(tick);
        try {
            let next = 0;
            const failed_files = [];
            const file_worker = async () => {
                while (!cancel_flag && next < dl_threads.length) {
                    const tk = dl_threads[next++];
                    try {
                        const blob = await dl_file(tk);
                        if (cancel_flag) throw new Error('Cancelled');
                        await write_file(dir, tk.rel, blob);
                        downloaded_files.push(tk);
                        tk.cb.checked = false;
                        sync_up(tk.cb.parentElement);
                    } catch (e) {
                        if (cancel_flag) return;
                        console.error('[gfdd] file download failed:', tk.rel, e);
                        failed_files.push(tk.rel);
                    };
                };
            };
            const fc = Math.min(clamp_num(config.max_parallel_file, 1, 10, 1), dl_threads.length);
            await Promise.all(Array.from({ length: fc }, file_worker));
            if (cancel_flag) {
                snack('已取消下载', 'Download cancelled');
            } else if (failed_files.length) {
                const names = failed_files.slice(0, 3).join(', ') + (failed_files.length > 3 ? '…' : '');
                snack_raw(t('下载完成，失败 ' + failed_files.length + ' 个文件：' + names, 'Download complete, ' + failed_files.length + ' file(s) failed: ' + names));
            } else {
                snack('下载完成', 'Download complete');
            };
        } catch (e) {
            console.error('[gfdd] download failed', e);
            snack('下载失败：' + (e && e.message ? e.message : e), 'Download failed: ' + (e && e.message ? e.message : e));
        } finally {
            is_downloading = false;
            for (const tk of dl_threads) {
                if (tk.prog) {
                    tk.prog.hidden = true;
                    tk.prog.value = 0;
                };
            };
            set_ui_disabled(false);
            update_dl_btn();
            ui.prog.hidden = true;
        };
    };

    // ---------- 面板事件 ----------
    function open_panel() {
        ui.overlay.hidden = false;
        apply_lang();
        ui.url.value = location.href.split(/[?#]/)[0];
        if (!api_supported) {
            ui.warn.hidden = false;
            ui.warn.textContent = t('当前浏览器缺少：', 'Missing APIs: ') + compat_list.join(', ');
        };
        get_dirlist();
    };
    ui.list.addEventListener('click', get_dirlist);
    ui.url.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') get_dirlist();
    });
    ui.dl.addEventListener('click', dl_files);
    ui.close.addEventListener('click', () => {
        if (!is_downloading) ui.overlay.hidden = true;
    });
    ui.set.addEventListener('click', () => {
        ui.settings.hidden = !ui.settings.hidden;
    });
    ui.lang.addEventListener('click', () => {
        config.lang = cur_lang() === 'zh' ? 'en' : 'zh';
        save_config();
        apply_lang();
    });
    ui.settings.addEventListener('change', (e) => {
        if (e.target.name === 'gfdd-src') src_visibility();
    });
    ui.chunk.addEventListener('input', () => { ui.chunk_v.textContent = ui.chunk.value; });
    ui.file.addEventListener('input', () => { ui.file_v.textContent = ui.file.value; });
    ui.save.addEventListener('click', () => {
        config.src = (root.querySelector('input[name=gfdd-src]:checked') || {}).value === 'jsdeliver' ? 'jsdeliver' : 'github';
        config.pit = ui.pit.value.trim();
        config.ghurl = ui.ghurl.value.trim();
        config.jsd_url = ui.jsdurl.value.trim();
        config.max_parallel_chunk = clamp_num(ui.chunk.value, 1, 64, config.max_parallel_chunk);
        config.max_parallel_file = clamp_num(ui.file.value, 1, 10, config.max_parallel_file);
        save_config();
        ui.settings.hidden = true;
        snack('配置已保存', 'Settings saved');
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !ui.overlay.hidden && !is_downloading) ui.overlay.hidden = true;
    });

    // ---------- 页面注入（参考油猴脚本：工具栏按钮 + kebab 菜单 + SPA 重注入） ----------
    function inject_toolbar() {
        const anchor = document.querySelector('[data-testid="tree-overflow-menu-anchor"]');
        if (!anchor) {
            document.querySelectorAll('.gfdd-toolbar-btn').forEach(b => b.remove());
            return;
        };
        if (document.querySelector('.gfdd-toolbar-btn')) return;
        // shortcut: 复制 GitHub 当前按钮的 class，自动适配 Primer 样式与暗色主题
        const b = document.createElement('button');
        b.type = 'button';
        b.className = anchor.className + ' gfdd-toolbar-btn';
        b.dataset.viewComponent = 'true';
        b.innerHTML = SVG_DL;
        const label = t('下载文件夹', 'Download folder');
        b.title = label;
        b.setAttribute('aria-label', label);
        b.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            open_panel();
        });
        anchor.parentElement.insertBefore(b, anchor);
    };
    function inject_menu() {
        const anchor = document.querySelector('[data-testid="tree-overflow-menu-anchor"][aria-expanded="true"]');
        if (!anchor) return;
        const portal = document.querySelector('#__primerPortalRoot__');
        if (!portal) return;
        const ul = portal.querySelector('ul[role="menu"]');
        if (!ul || ul.querySelector('.gfdd-menu-item')) return;
        const li = document.createElement('li');
        li.className = 'gfdd-menu-item';
        li.setAttribute('role', 'none');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gfdd-menu-btn';
        btn.setAttribute('role', 'menuitem');
        btn.textContent = t('下载文件夹（FSA）', 'Download folder (FSA)');
        btn.addEventListener('click', () => {
            anchor.click();
            open_panel();
        });
        li.appendChild(btn);
        ul.appendChild(li);
    };
    let raf_pending = false;
    const mo = new MutationObserver(() => {
        if (raf_pending) return;
        raf_pending = true;
        requestAnimationFrame(() => {
            raf_pending = false;
            inject_toolbar();
            inject_menu();
        });
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });

    apply_config_ui();
    apply_lang();
    inject_toolbar();
    inject_menu();
})();