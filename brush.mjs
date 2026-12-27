#!/usr/bin/env node
/**
 * 一键全科目刷题入口。
 *
 * 用户说“刷题”时运行本脚本：
 *   1. 读取当前登录账号的全部课程
 *   2. 重新扫描全部课程的章节测验
 *   3. 按顺序完成所有未完成测验
 *      包括 测一测、单元测验、章节测验、项目测试题、在线测试、非任务点 等
 *
 * 不刷视频；人脸采集、验证码、登录失效会停止或跳过对应课程。
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const steps = ["fetch-courses.mjs", "scan2.mjs", "auto-all.mjs"];

for (const step of steps) {
  const file = path.join(here, step);
  if (!existsSync(file)) {
    console.error(`MISSING ${step}`);
    process.exit(1);
  }
  console.log(`\n===== ${step} =====`);
  execFileSync(process.execPath, [file], {
    cwd: here,
    stdio: "inherit",
    env: process.env,
  });
}

console.log("\nBRUSH_ALL_DONE");
