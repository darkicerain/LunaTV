/**
 * src/instrumentation.ts：Windows 系统自带 USERNAME 会遮蔽 .env 中的站长账号，
 * register() 需按 .env 声明纠正（仅 win32、仅当 .env 声明了 USERNAME）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { register } from "@/instrumentation";
import { resetOwnerUsernameGuard } from "@/lib/owner-username";

// register() 会启动内置定时调度；测试里 mock 掉，避免真的起定时器/发请求
const startCronScheduler = jest.fn();
jest.mock("@/lib/cron-scheduler", () => ({
  startCronScheduler: () => startCronScheduler(),
}));

function makeTempEnv(contents: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "luna-env-"));
  fs.writeFileSync(path.join(dir, ".env"), contents, "utf8");
  return dir;
}

function setPlatform(platform: string) {
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
}

describe("instrumentation USERNAME 纠正", () => {
  const originalPlatform = process.platform;
  const originalUsername = process.env.USERNAME;
  let cwdSpy: jest.SpyInstance | undefined;
  let warnSpy: jest.SpyInstance | undefined;

  beforeEach(() => {
    resetOwnerUsernameGuard();
    startCronScheduler.mockClear();
    warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    setPlatform(originalPlatform);
    if (originalUsername === undefined) delete process.env.USERNAME;
    else process.env.USERNAME = originalUsername;
    cwdSpy?.mockRestore();
    warnSpy?.mockRestore();
    cwdSpy = undefined;
    warnSpy = undefined;
  });

  it("win32 下按 .env 覆盖被系统变量遮蔽的 USERNAME", async () => {
    const dir = makeTempEnv("PASSWORD=111111\nUSERNAME=admin\n");
    setPlatform("win32");
    process.env.USERNAME = "someone";
    cwdSpy = jest.spyOn(process, "cwd").mockReturnValue(dir);

    await register();

    expect(process.env.USERNAME).toBe("admin");
    expect(warnSpy).toHaveBeenCalled();
  });

  it("非 win32 平台不做任何修改", async () => {
    const dir = makeTempEnv("USERNAME=admin\n");
    setPlatform("linux");
    process.env.USERNAME = "deploy";
    cwdSpy = jest.spyOn(process, "cwd").mockReturnValue(dir);

    await register();

    expect(process.env.USERNAME).toBe("deploy");
    expect(warnSpy).not.toHaveBeenCalled();
    // 任何平台都要先启动内置定时调度
    expect(startCronScheduler).toHaveBeenCalled();
  });

  it(".env 未声明 USERNAME 时保持系统值", async () => {
    const dir = makeTempEnv("PASSWORD=111111\n");
    setPlatform("win32");
    process.env.USERNAME = "someone";
    cwdSpy = jest.spyOn(process, "cwd").mockReturnValue(dir);

    await register();

    expect(process.env.USERNAME).toBe("someone");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("去除引号后值一致则不告警", async () => {
    const dir = makeTempEnv('USERNAME="admin"\n');
    setPlatform("win32");
    process.env.USERNAME = "admin";
    cwdSpy = jest.spyOn(process, "cwd").mockReturnValue(dir);

    await register();

    expect(process.env.USERNAME).toBe("admin");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("只纠正一次，后续调用被守卫跳过", async () => {
    const dir = makeTempEnv("USERNAME=admin\n");
    setPlatform("win32");
    process.env.USERNAME = "someone";
    cwdSpy = jest.spyOn(process, "cwd").mockReturnValue(dir);

    await register();
    expect(process.env.USERNAME).toBe("admin");

    process.env.USERNAME = "changed-later";
    await register();
    expect(process.env.USERNAME).toBe("changed-later");
  });
});
