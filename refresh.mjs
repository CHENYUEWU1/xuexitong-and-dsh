#!/usr/bin/env node
// 只刷新「当前账号的全部课程 + 章节测验目录」：fetch-courses -> scan2（不做题、不刷视频）
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const step of ["fetch-courses.mjs", "scan2.mjs"]) {
  console.log("\n===== " + step + " =====");
  execFileSync(process.execPath, [path.join(here, step)], { cwd: here, stdio: "inherit" });
}
console.log("\nREFRESH_DONE");
