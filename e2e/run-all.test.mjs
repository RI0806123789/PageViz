// @vitest-environment node
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Windows の process.kill はシグナルを配送せず、対象を強制終了する。
it.skipIf(process.platform === "win32").each([
  ["SIGINT", 130],
  ["SIGTERM", 143],
])("%s で実行中のスイートを止め、再試行も次のスイートも走らせない", async (signal, code) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runner-test-"));
  try {
    fs.copyFileSync(new URL("./run-all.mjs", import.meta.url), path.join(dir, "run-all.mjs"));
    fs.symlinkSync(fileURLToPath(new URL("./helpers", import.meta.url)), path.join(dir, "helpers"));
    fs.writeFileSync(path.join(dir, "extension.mjs"), `
      import fs from "node:fs";
      import os from "node:os";
      import path from "node:path";
      fs.mkdtempSync(path.join(os.tmpdir(), "pageviz-extension-"));
      // SIGTERM では応答しない子の強制終了も確かめる。
      process.on("SIGTERM", () => {});
      console.log("ready", process.pid);
      setTimeout(() => process.exit(1), 5000);
    `);
    const runner = spawn(process.execPath, ["run-all.mjs", "extension", "ui", "--retry=1"], {
      cwd: dir,
      env: { ...process.env, TMPDIR: dir },
    });
    let output = "";
    let pid;
    runner.stdout.on("data", (chunk) => {
      output += chunk;
      const ready = output.match(/ready (\d+)\n/);
      if (ready && !pid) {
        pid = Number(ready[1]);
        runner.kill(signal);
      }
    });
    expect(await once(runner, "close")).toEqual([code, null]);
    expect(pid).toBeDefined();
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
    expect(output).not.toMatch(/もう一度|========== ui/);
    expect(fs.readdirSync(dir).filter((name) => name.startsWith("pageviz-"))).toEqual([]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 10000);
