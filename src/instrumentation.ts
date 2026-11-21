import fs from "node:fs";
import path from "node:path";

/**
 * Windows 自带系统环境变量 USERNAME，dotenv 不会覆盖进程已存在的变量，
 * 导致 .env 中的站长账号失效（登录 role 降级、后台接口 401）。
 * 这里在服务端启动时按 .env 声明的 USERNAME 纠正一次。
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;
  if (process.platform !== "win32") return;
  if (process.env.LUNATV_USERNAME_RESOLVED === "1") return;
  process.env.LUNATV_USERNAME_RESOLVED = "1";

  const root = process.cwd();
  // .env.development*.local 优先级最高，其次 .env.development / .env.local，最后 .env
  const candidates = [".env.development.local", ".env.local", ".env.development", ".env"];
  let declared: string | undefined;
  for (const file of candidates) {
    let text = "";
    try {
      text = fs.readFileSync(path.join(root, file), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      if (line.trim().startsWith("#")) continue;
      const m = line.match(/^\s*USERNAME\s*=\s*(.*)$/);
      if (m) {
        declared = m[1].trim().replace(/^["']|["']$/g, "");
        break;
      }
    }
    if (declared) break;
  }
  if (!declared) return;

  if (process.env.USERNAME !== declared) {
    const osValue = process.env.USERNAME;
    process.env.USERNAME = declared;
    console.warn(
      `[startup] Windows 系统变量 USERNAME(${osValue}) 与 .env 冲突，已使用站长账号 "${declared}"`
    );
  }
}
