#!/usr/bin/env node
/* eslint-disable no-console */

/**
 * 修复 `next build` standalone 产物里的 node_modules 软链，使其能在 Docker 镜像内解析。
 *
 * 背景：pnpm 用软链组织依赖，Next 的 nft 追踪会把这批软链一起写进
 * `.next/standalone/node_modules`。在 Linux 上构建时它们是仓库内的相对软链，镜像里可直接用；
 * 但在 Windows 上编译时软链目标是宿主机绝对路径（`E:/work/code/LunaTV/node_modules/...`），
 * 复制进 Linux 镜像就是断链，启动即 `Cannot find module 'next'`。
 *
 * 这里只改软链本身：把宿主机绝对路径重写为指向镜像内对应位置（standalone 自带的 `.pnpm`
 * 实体目录）的**相对软链**，保持 pnpm 的解析语义 —— `node_modules/.pnpm/<pkg>/node_modules/`
 * 下的同级目录就是该包的依赖，node 解析软链后从真实路径向上查找，所以层级不能摊平。
 * 解析不到的软链（例如按 .dockerignore 排除的 win32 sharp 原生二进制）直接删除；
 * 可选依赖缺失不影响运行（next.config.js 里 images.unoptimized，运行时不加载 sharp）。
 *
 * 只在镜像构建期运行（见 Dockerfile.prebuilt 的 prep 阶段），不影响宿主机开发流程。
 * 用法：node scripts/dockerize-standalone-links.js [standalone 目录，默认 .next/standalone]
 */

const fs = require('fs');
const path = require('path');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..', '.next', 'standalone'));
const nmRoot = path.join(root, 'node_modules');

/** 把宿主机绝对路径的软链目标映射到镜像内的等价路径；无法映射时返回 null。 */
function mapTarget(target) {
  const isAbsolute = /^[A-Za-z]:[\\/]/.test(target) || target.startsWith('/');
  if (!isAbsolute) return null; // 仓库内相对软链：镜像里同样有效，保持原样
  const norm = target.replace(/\\/g, '/');
  const idx = norm.indexOf('/node_modules/');
  if (idx === -1) return null;
  const rel = norm.slice(idx + '/node_modules/'.length);
  return path.join(nmRoot, rel);
}

let relinked = 0;
let removed = 0;
let kept = 0;

/** 递归重写 node_modules 下所有软链。 */
function walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(full);
      const mapped = mapTarget(target);
      if (!mapped) {
        kept++;
        continue;
      }
      fs.rmSync(full);
      if (fs.existsSync(mapped)) {
        // 相对软链：镜像内任意 WORKDIR 路径都成立
        fs.symlinkSync(path.relative(path.dirname(full), mapped), full, 'dir');
        relinked++;
      } else {
        removed++;
      }
      continue;
    }
    if (entry.isDirectory()) walk(full);
  }
}

if (!fs.existsSync(nmRoot)) {
  console.log(`[dockerize-standalone-links] 未找到 ${nmRoot}，跳过`);
  process.exit(0);
}

walk(nmRoot);
console.log(
  `[dockerize-standalone-links] 重写软链 ${relinked} 个，删除无法解析的 ${removed} 个，保持原样 ${kept} 个`
);
