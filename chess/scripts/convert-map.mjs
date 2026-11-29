// one-off: rero_chess assets/map/lue_first.luaon -> public/assets/map/lue_first.json
// ponytail: minimal parser for the exact Lua subset used by map files (locals, tables, arithmetic, strings, identifiers)
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, '../rero_chess/assets/map/lue_first.luaon');
const outDir = resolve(root, 'public/assets/map');
const text = readFileSync(src, 'utf8');

let i = 0;
const locals = {};
const skip = () => { while (i < text.length && /\s/.test(text[i])) i++; if (text.startsWith('--', i)) { while (i < text.length && text[i] !== '\n') i++; skip(); } };
const expect = (c) => { skip(); if (text[i] !== c) throw new Error(`expected ${c} at ${i}: ${text.slice(i, i + 30)}`); i++; };

function parseNumber() {
    skip();
    const s = text.slice(i);
    const m = /^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s);
    if (!m) throw new Error(`number at ${i}: ${s.slice(0, 30)}`);
    i += m[0].length;
    return Number(m[0]);
}

function parseTerm() { // * / ^ bind tighter than + -
    let v = parseUnary();
    for (;;) {
        skip();
        const op = text[i];
        if (op === '*') { i++; v *= parseUnary(); }
        else if (op === '/') { i++; v /= parseUnary(); }
        else if (op === '^') { i++; v **= parseUnary(); }
        else return v;
    }
}
function parseUnary() {
    skip();
    if (text[i] === '-') { i++; return -parseUnary(); }
    if (text[i] === '(') { i++; const v = parseExpr(); expect(')'); return v; }
    if (/[\d.]/.test(text[i])) return parseNumber();
    return locals[parseIdent()];
}
function parseExpr() {
    let v = parseTerm();
    for (;;) {
        skip();
        const op = text[i];
        if (op === '+') { i++; v += parseTerm(); }
        else if (op === '-') { i++; v -= parseTerm(); }
        else return v;
    }
}

function parseString() {
    expect('"');
    let s = '';
    while (text[i] !== '"') {
        if (text[i] === '\\') { s += { n: '\n', t: '\t', '"': '"', '\\': '\\' }[text[++i]]; i++; }
        else s += text[i++];
    }
    i++;
    return s;
}

function parseIdent() {
    const m = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(text.slice(i));
    if (!m) throw new Error(`ident at ${i}: ${text.slice(i, i + 30)}`);
    i += m[0].length;
    return m[0];
}

function parseValue() {
    skip();
    if (text[i] === '{') return parseTable();
    if (text[i] === '"') return parseString();
    if (text[i] === "'") { // single-quoted strings: prop strings carry \n escapes too
        i++;
        let s = '';
        while (text[i] !== "'") {
            if (text[i] === '\\') { s += { n: '\n', t: '\t', "'": "'", '\\': '\\' }[text[++i]]; i++; }
            else s += text[i++];
        }
        i++;
        return s;
    }
    if (/[-\d.]/.test(text[i])) return parseExpr();
    const id = parseIdent();
    if (id in locals) return locals[id]; // `h` / `t` stay available, like real Lua locals
    return id; // COLOR.LB, TEX.world.default, QUAD.world.hospital ...
}

function parseTable() {
    expect('{');
    const out = [];      // positional
    const keyed = {};    // named
    for (;;) {
        skip();
        if (text[i] === '}') { i++; break; }
        if (text[i] === ',') { i++; continue; }
        const key = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(text.slice(i));
        if (key) { i += key[0].length; keyed[key[1]] = parseValue(); }
        else out.push(parseValue());
    }
    return Object.keys(keyed).length ? { ...keyed, __arr: out } : out;
}

let data;
for (;;) {
    skip();
    if (text.startsWith('local', i)) {
        const m = /^local\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(text.slice(i));
        i += m[0].length;
        locals[m[1]] = parseExpr();
    } else if (text.startsWith('return', i)) {
        i += 6;
        data = parseValue();
        break;
    } else throw new Error(`trailing garbage at ${i}: ${text.slice(i, i + 40)}`);
}

const table = v => (Array.isArray(v) ? v : { ...v, ...(v.__arr.length ? { __arr: v.__arr } : {}) });

const playerData = table(data.playerData).map(p => table(p));
const decoData = table(data.decoData).map(d => table(d));
const mapData = table(data.mapData).map(c => {
    const t = table(c);
    if (t.x !== undefined) return { x: t.x, y: t.y, prop: t.prop };
    const [dx, dy] = Array.isArray(t) ? t : t.__arr;
    return { dx, dy, prop: t.prop };
});

mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'lue_first.json'), JSON.stringify({ playerData, decoData, mapData }, null, 1));
copyFileSync(src, resolve(outDir, 'lue_first.luaon'));

console.log(`players=${playerData.length} deco=${decoData.length} cells=${mapData.length}`);
console.log('cell1', mapData[0], 'cell74', mapData[73], 'last', mapData.at(-1));
console.log('deco', JSON.stringify(decoData));