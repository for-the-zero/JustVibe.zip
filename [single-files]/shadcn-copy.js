// ==UserScript==
// @name         shadcn/ui docs 复制防劫持
// @namespace    https://ui.shadcn.com/
// @version      1.0.0
// @description  修复 ui.shadcn.com 用过搜索框后 Ctrl+C 被替换成安装命令的 bug，恢复正常复制选中文本
// @match        https://ui.shadcn.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

// https://greasyfork.org/zh-CN/scripts/608053-shadcn-ui-docs-%E5%A4%8D%E5%88%B6%E9%98%B2%E5%8A%AB%E6%8C%81

(() => {
    'use strict';

    // 命令菜单（搜索框）打开时放行，保留其“Ctrl+C 复制安装命令”的原生功能
    const isMenuOpen = () => !!document.querySelector('[role="dialog"][data-state="open"]');

    // 在捕获阶段最顶层拦截 Ctrl/Cmd+C，阻止站点的 keydown 劫持；
    // 不调用 preventDefault，浏览器默认复制行为照常执行
    const blockKeyDown = (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'c') return;
        if (isMenuOpen()) return;
        e.stopImmediatePropagation();
    };

    // 双保险：拦截 copy/cut 事件上的劫持（右键菜单复制也走这里），默认行为不受影响
    const blockCopy = (e) => {
        if (isMenuOpen()) return;
        e.stopImmediatePropagation();
    };

    window.addEventListener('keydown', blockKeyDown, true);
    window.addEventListener('copy', blockCopy, true);
    window.addEventListener('cut', blockCopy, true);
})();