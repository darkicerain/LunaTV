import { resolveOwnerUsernameOnce } from "@/lib/owner-username";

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
  resolveOwnerUsernameOnce();
}
