#!/usr/bin/env node
/**
 * 构建时把 dist/ 下的静态文件打包进 exe。
 * 生成 src/__static_bundle__.ts：一个 Record<string, string>，key 为相对路径，value 为 base64。
 * server.ts 在运行态检测不到本地静态文件时，把 bundle 解压到临时目录再 serve。
 */
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'fs';
import { join, relative } from 'path';
import { fileURLToPath } from 'url';

const root = fileURLToPath(new URL('..', import.meta.url));
const distDir = join(root, 'dist');
const outDir = join(root, 'src');
const outFile = join(outDir, '__static_bundle__.ts');

// 收集 dist/ 下所有文件（排除 exe 本身）
const files = [];
function walk(dir, prefix = '') {
	for (const entry of readdirSync(dir)) {
		if (entry.endsWith('.exe')) continue;
		const full = join(dir, entry);
		const rel = prefix ? `${prefix}/${entry}` : entry;
		const st = statSync(full);
		if (st.isDirectory()) walk(full, rel);
		else if (st.isFile()) files.push({ rel, full });
	}
}
walk(distDir);

if (files.length === 0) {
	console.log('[embed-static] dist/ 为空或不存在，跳过');
	process.exit(0);
}
console.log(`[embed-static] 打包 ${files.length} 个文件到 src/__static_bundle__.ts`);

const lines = [
	`// 由 scripts/embed-static.mjs 自动生成，勿手动编辑`,
	`export const STATIC_BUNDLE: Record<string, string> = {`,
];
for (const { rel, full } of files) {
	const data = readFileSync(full);
	const b64 = data.toString('base64');
	lines.push(`\t${JSON.stringify(rel)}: ${JSON.stringify(b64)},`);
}
lines.push(`};`);
lines.push(``);

writeFileSync(outFile, lines.join('\n'), 'utf8');
console.log(`[embed-static] 完成，输出大小 ${(Buffer.byteLength(lines.join('\n')) / 1024 / 1024).toFixed(1)} MB`);

// 同时生成 .d.ts 声明文件（tsc 类型检查用，bun compile 用真实 .ts）
const dtsFile = join(outDir, '__static_bundle__.d.ts');
writeFileSync(dtsFile, `export declare const STATIC_BUNDLE: Record<string, string>;\n`, 'utf8');
