import fs from 'node:fs';
import path from 'node:path';

/**
 * Windows 自带系统环境变量 USERNAME（登录名）会遮蔽 .env 里声明的站长账号，
 * dotenv 不覆盖已存在的变量，于是登录 role 降级、后台接口 401。
 *
 * 这里按 .env 声明纠正 `process.env.USERNAME`。每个进程（Next dev 下处理请求的
 * worker 与 instrumentation 所在进程可能不同）都要各自纠正一次，所以既由
 * instrumentation.register() 调用，也由 getConfig() 兜底调用。
 */
let resolved = false;

function readDeclaredUsername(root: string): string | undefined {
  // .env.development*.local 优先级最高，其次 .env.development / .env.local，最后 .env
  const candidates = ['.env.development.local', '.env.local', '.env.development', '.env'];
  for (const file of candidates) {
    let text = '';
    try {
      text = fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (line.trim().startsWith('#')) continue;
      const m = line.match(/^\s*USERNAME\s*=\s*(.*)$/);
      if (m) return m[1].trim().replace(/^["']|["']$/g, '');
    }
  }
  return undefined;
}

export function resolveOwnerUsernameOnce(): void {
  if (resolved) return;
  resolved = true;
  if (process.platform !== 'win32') return;
  const declared = readDeclaredUsername(process.cwd());
  if (!declared || process.env.USERNAME === declared) return;

  const osValue = process.env.USERNAME;
  process.env.USERNAME = declared;
  console.warn(
    `[startup] Windows 系统变量 USERNAME(${osValue}) 与 .env 冲突，已使用站长账号 "${declared}"`
  );
}

/** 仅供测试重置进程内守卫 */
export function resetOwnerUsernameGuard(): void {
  resolved = false;
}
