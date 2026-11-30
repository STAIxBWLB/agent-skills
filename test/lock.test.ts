import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withLock } from "../src/home.ts";
import { repoRoot, sandbox, type Sandbox } from "./helpers.ts";

let box: Sandbox;
beforeEach(() => { box = sandbox(); });
afterEach(() => box.cleanup());

/** A pid that is certainly not running: a child that has already exited. */
function deadPid(): number {
  const p = Bun.spawnSync(["sh", "-c", "echo $$"]);
  return Number.parseInt(p.stdout.toString(), 10);
}

test("a stale lock is refused with its pid, never taken over, and left in place", async () => {
  const lock = join(box.base, "x.lock");
  writeFileSync(lock, `${deadPid()}\n`);
  const script = join(box.base, "contend.ts");
  writeFileSync(script, `
import { withLock } from ${JSON.stringify(join(repoRoot, "src", "home.ts"))};
try {
  withLock(${JSON.stringify(lock)}, () => { console.log("entered"); });
} catch (error) {
  console.log((error as { code?: string }).code);
}
`);
  const procs = Array.from({ length: 6 }, () => Bun.spawn(["bun", script], { stdout: "pipe" }));
  await Promise.all(procs.map((p) => p.exited));
  const outs = await Promise.all(procs.map(async (p) => (await new Response(p.stdout).text()).trim()));
  expect(outs).toEqual(Array(6).fill("lock_held"));
  expect(existsSync(lock)).toBe(true);
});

test("contenders on a live lock run one at a time", async () => {
  const lock = join(box.base, "y.lock");
  const log = join(box.base, "log");
  mkdirSync(box.base, { recursive: true });
  writeFileSync(log, "");
  const script = join(box.base, "serial.ts");
  writeFileSync(script, `
import { appendFileSync } from "node:fs";
import { withLock } from ${JSON.stringify(join(repoRoot, "src", "home.ts"))};
withLock(${JSON.stringify(lock)}, () => {
  appendFileSync(${JSON.stringify(log)}, "in\\n");
  Bun.sleepSync(40);
  appendFileSync(${JSON.stringify(log)}, "out\\n");
});
`);
  const procs = Array.from({ length: 5 }, () => Bun.spawn(["bun", script]));
  expect(await Promise.all(procs.map((p) => p.exited))).toEqual(Array(5).fill(0));
  expect(readFileSync(log, "utf8")).toBe("in\nout\n".repeat(5));
  expect(existsSync(lock)).toBe(false);
});

test("release never unlinks a lock file that is no longer ours", () => {
  const lock = join(box.base, "z.lock");
  withLock(lock, () => {
    Bun.spawnSync(["rm", lock]);
    writeFileSync(lock, "999999\n");
  });
  expect(readFileSync(lock, "utf8")).toBe("999999\n");
});

test("a non-regular lock is refused without opening its target", async () => {
  const lock = join(box.base, "unreadable.lock");
  const target = join(box.base, "missing");
  symlinkSync(target, lock);
  const script = join(box.base, "refuse.ts");
  writeFileSync(script, `
import { withLock } from ${JSON.stringify(join(repoRoot, "src", "home.ts"))};
try {
  withLock(${JSON.stringify(lock)}, () => { throw new Error("unexpected lock acquisition"); }, 300);
} catch (error) {
  console.log(JSON.stringify({ code: error.code, message: error.message, next: error.next }));
}
`);
  const result = Bun.spawn(["bun", script], { stdout: "pipe" });
  const timer = setTimeout(() => result.kill(), 1500);
  try {
    expect(await result.exited).toBe(0);
    const refusal = JSON.parse(await new Response(result.stdout).text());
    expect(refusal.code).toBe("lock_held");
    expect(refusal.message).toContain(lock);
    expect(refusal.next).toBe(`rm ${lock}`);
    expect(readlinkSync(lock)).toBe(target);
  } finally {
    clearTimeout(timer);
  }
});
