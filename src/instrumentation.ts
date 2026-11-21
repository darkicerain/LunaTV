import fs from "node:fs";
import path from "node:path";

/**
 * 服务端启动钩子：
 * 1) Windows 自带系统环境变量 USERNAME 会遮蔽 .env 中的站长账号（dotenv 不覆盖已存在变量），
 *    导致登录 role 降级、后台接口 401，这里按 .env 声明的 USERNAME 纠正一次。
 * 2) 启动内置定时调度：自建部署没有平台 Cron，由进程自己按 CronConfig.schedule 触发 /api/cron。
 */
async function startInternalCronScheduler() {
  try {
    const mod = await import("@/lib/cron-scheduler");
    mod.startCronScheduler();
  } catch (err) {
    console.warn("[startup] 内置定时调度启动失败:", err);
  }
}

export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;

  await startInternalCronScheduler();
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
