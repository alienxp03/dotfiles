import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { SubagentSnapshot } from "./src/domain.ts";
import { SubagentActivityWidget } from "./src/ui/activity.ts";

test("prompts keep live previews and dismiss settled history", async () => {
  const snapshots: SubagentSnapshot[] = [];
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const manager = {
    view: {
      list: () => snapshots,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      setOnSettled: () => {},
      stats: () => ({ totalAgents: snapshots.length, agentTimeMs: 0, wallTimeMs: 0 }),
    },
    spawn: (_backend: string, task: { title: string }) => {
      const snap = {
        id: `sa-${snapshots.length + 1}`, title: task.title,
        origin: "model", backend: "pi", status: "running",
        createdAt: snapshots.length + 1, lastActivityAt: 1,
        cwd: process.cwd(), prompt: "test", meta: { backend: "pi" },
        usage: {}, transcript: [], liveTools: [], queued: [], finalText: "", turns: 0,
      } as SubagentSnapshot;
      snapshots.push(snap);
      notify();
      return snap;
    },
  };
  const runtimeMock = mock.module("./src/runtime.ts", {
    namedExports: {
      createSubagentRuntime: () => ({ runPromise: async () => manager, dispose: async () => {} }),
      runTool: async (_runtime: unknown, result: unknown) => result,
    },
  });
  const { default: extension } = await import("./index.ts");
  const events = new Map<string, (...args: any[]) => any>();
  const tools = new Map<string, any>();
  let widget: SubagentActivityWidget | undefined;
  const currentWidget = () => widget;
  let installs = 0;
  const ui = {
    addAutocompleteProvider: () => {},
    setWidget: (_id: string, factory: any) => {
      widget?.dispose();
      widget = factory?.({ requestRender: () => {}, addInputListener: () => () => {} }, {
        fg: (_color: string, text: string) => text,
      });
      if (factory) installs++;
    },
  };
  const ctx = { mode: "tui", hasUI: true, ui, cwd: process.cwd(), isProjectTrusted: () => true };
  const reportedRunning: number[] = [];
  extension({
    on: (name: string, handler: any) => events.set(name, handler),
    events: { emit: (name: string, data: { running: number }) => {
      if (name === "kesh:subagents") reportedRunning.push(data.running);
    } },
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: () => {}, registerMessageRenderer: () => {}, registerEntryRenderer: () => {},
    getThinkingLevel: () => "medium",
  } as unknown as ExtensionAPI);
  const spawn = (name: string) => tools.get("subagent_spawn").execute("call", {
    name, harness: "pi", prompt: "test",
  }, undefined, undefined, ctx);
  try {
    await events.get("session_start")!({}, ctx);
    await spawn("first-old");
    await spawn("second-old");
    const originalWidget = widget;
    assert.ok(originalWidget);
    await events.get("input")!({ source: "interactive", text: "next question" }, ctx);
    assert.equal(widget, originalWidget, "a main-chat prompt must not remove the live widget");
    assert.match(originalWidget.render(100).join("\n"), /first-old[\s\S]*second-old/);

    await spawn("third-old");
    snapshots[0] = { ...snapshots[0], status: "done" };
    notify();
    assert.match(originalWidget.render(100).join("\n"), /first-old/, "recent results stay until the next prompt");
    await events.get("input")!({ source: "interactive", text: "follow up", streamingBehavior: "followUp" }, ctx);
    assert.equal(widget, originalWidget, "a queued prompt must also keep the live widget");
    const liveRows = originalWidget.render(100).join("\n");
    assert.match(liveRows, /second-old[\s\S]*third-old/);
    assert.doesNotMatch(liveRows, /first-old|\+1 more/);

    snapshots[1] = { ...snapshots[1], status: "done" };
    notify();
    assert.equal(widget, originalWidget, "one agent is still running");
    assert.doesNotMatch(originalWidget.render(100).join("\n"), /second-old/);
    snapshots[2] = { ...snapshots[2], status: "done" };
    notify();
    assert.equal(widget, undefined, "the live widget clears when the last agent settles");
    assert.deepEqual(reportedRunning, [0, 1, 2, 3, 2, 1, 0]);
    await events.get("input")!({ source: "interactive", text: "next task" }, ctx);
    await spawn("new-agent");
    assert.deepEqual(reportedRunning, [0, 1, 2, 3, 2, 1, 0, 1]);
    assert.equal(installs, 2);
    const newWidget = currentWidget();
    assert.ok(newWidget);
    const rendered = newWidget.render(100).join("\n");
    assert.match(rendered, /new-agent/);
    assert.doesNotMatch(rendered, /first-old|second-old|third-old|\+1 more/);
    assert.equal(snapshots.length, 4, "history remains available");
    snapshots[3] = { ...snapshots[3], status: "done" };
    notify();
    await events.get("input")!({ source: "extension", text: "automatic result" }, ctx);
    assert.ok(widget, "automatic messages must not hide completed previews");
    await events.get("input")!({ source: "interactive", text: "thanks" }, ctx);
    notify();
    assert.equal(widget, undefined, "a new prompt also hides completed previews");
  } finally {
    await events.get("session_shutdown")!({}, ctx);
    runtimeMock.restore();
  }
});
