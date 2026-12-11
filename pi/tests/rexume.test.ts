import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";

test("Rexume polls the macOS inbox, retries delivery, and stops polling on shutdown", { skip: process.platform !== "darwin" }, async t => {
  const directory = await mkdtemp(resolve("aux/rexume-poll-"));
  const home = process.env.HOME;
  t.after(async () => {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    await rm(directory, { recursive: true, force: true });
  });
  process.env.HOME = directory;
  t.mock.module("node:child_process", { namedExports: { execFile: () => ({}) } });
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { default: install } = await import("../extensions/rexume.ts");
  type Handler = (event: { reason: string }, context: typeof ctx) => void;
  const handlers = new Map<string, Handler>();
  const notices: string[] = [];
  const delivered: string[] = [];
  let refuse = true;
  const ctx = {
    mode: "tui" as const,
    hasUI: true,
    ui: { notify: (notice: string) => notices.push(notice) },
    sessionManager: { getSessionId: () => "test/session", getSessionFile: () => undefined },
  };
  install({
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    sendMessage: ({ content }: { content: string }) => {
      if (refuse) throw new Error("not yet accepting messages");
      delivered.push(content);
    },
  } as unknown as Parameters<typeof install>[0]);
  const inbox = join(directory, ".local/state/rexume/inbox/test_session");
  const queue = (id: string) => writeFile(join(inbox, `${id}.json`), JSON.stringify({ text: id }));
  await mkdir(inbox, { recursive: true });
  await queue("pending");
  handlers.get("session_start")!({ reason: "startup" }, ctx);
  t.after(() => handlers.get("session_shutdown")!({ reason: "reload" }, ctx));
  t.mock.timers.tick(500);
  assert.deepEqual(delivered, []);
  assert.deepEqual(await readdir(inbox), ["pending.json"]);
  assert.equal(notices.length, 1);

  refuse = false;
  t.mock.timers.tick(500);
  assert.deepEqual(delivered, ["pending"]);
  assert.deepEqual(await readdir(inbox), ["pending.accepted"]);

  handlers.get("session_shutdown")!({ reason: "reload" }, ctx);
  await queue("during-reload");
  t.mock.timers.tick(1000);
  assert.deepEqual(delivered, ["pending"]);
  handlers.get("session_start")!({ reason: "reload" }, ctx);
  await queue("after-reload");
  t.mock.timers.tick(500);
  assert.deepEqual(delivered, ["pending", "during-reload", "after-reload"]);
});
