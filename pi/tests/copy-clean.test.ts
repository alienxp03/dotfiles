import assert from "node:assert/strict";
import { mock, test } from "bun:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const copied: string[] = [];
mock.module("@earendil-works/pi-coding-agent", () => ({
  copyToClipboard: async (text: string) => { copied.push(text); },
}));
const { default: install, selectQuote } = await import("../extensions/copy-clean.ts");

const reply = "Why the CPU spike lasted:\n\n> The slow Booking Store search delayed the acknowledgement.\n\n> Pub/Sub then gave the job to another worker.";

test("copies only the last quote, with no markers or surrounding text", () => {
  assert.equal(selectQuote(reply), "Pub/Sub then gave the job to another worker.");
});

test("selects an earlier quote by its opening text", () => {
  assert.equal(selectQuote(reply, " the slow booking store "), "The slow Booking Store search delayed the acknowledgement.");
  assert.equal(selectQuote(reply, "missing"), undefined);
});

test("keeps quote paragraph breaks and ignores fenced code", () => {
  assert.equal(selectQuote("  > First paragraph\r\n  >\r\n  > Second paragraph\r\n\r\n```md\r\n> Not a quote\r\n```"), "First paragraph\n\nSecond paragraph");
  assert.equal(selectQuote("No quote here"), undefined);
});

test("the command copies from the latest reply and leaves the clipboard alone on a miss", async () => {
  let handler!: Parameters<ExtensionAPI["registerCommand"]>[1]["handler"];
  install({
    registerCommand: (name, command) => {
      assert.equal(name, "copy-clean");
      handler = command.handler;
    },
  } as ExtensionAPI);

  const entries = ["> Older quote", reply].map((text) => ({
    type: "message",
    message: { role: "assistant", content: [{ type: "text", text }] },
  }));
  const notices: string[] = [];
  const ctx = {
    sessionManager: { getBranch: () => entries },
    ui: { notify: (message: string) => notices.push(message) },
  } as unknown as Parameters<typeof handler>[1];

  await handler("The slow Booking Store", ctx);
  await handler("Older quote", ctx);
  assert.deepEqual(copied, ["The slow Booking Store search delayed the acknowledgement."]);
  assert.deepEqual(notices, ["Quote copied to the clipboard", "No quote starts with that text in the latest reply"]);
});
