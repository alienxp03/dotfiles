// Adapted from Kun Chen's Pi Calm (MIT). See ../LICENSE.
import { ToolExecutionComponent, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";

type ToolRow = {
  ui?: TUI;
  imageComponents?: Component[];
  imageSpacers?: Component[];
};

const patchKey = Symbol.for("dotfiles.pi.calm.toolRowsByTui");

function toolRowVisibility(): WeakMap<TUI, () => boolean> {
  const prototype = ToolExecutionComponent.prototype as ToolExecutionComponent & {
    [patchKey]?: WeakMap<TUI, () => boolean>;
  };
  if (prototype[patchKey]) return prototype[patchKey];

  const visibility = new WeakMap<TUI, () => boolean>();
  const render = prototype.render;
  prototype.render = function (width) {
    const row = this as unknown as ToolRow;
    if (!row.ui || !visibility.get(row.ui)?.() || !row.imageComponents || !row.imageSpacers) {
      return render.call(this, width);
    }

    const lines: string[] = [];
    for (const [index, image] of row.imageComponents.entries()) {
      lines.push(...(row.imageSpacers[index]?.render(width) ?? []), ...image.render(width));
    }
    return lines;
  };
  prototype[patchKey] = visibility;
  return visibility;
}

export function bindCalmToolRows(ui: ExtensionUIContext, isActive: () => boolean): () => void {
  const visibility = toolRowVisibility();
  // The widget factory receives the same TUI as Pi's live and restored tool rows.
  // Capture it without keeping a widget on screen or changing HTML renderers.
  let terminal: TUI | undefined;
  const key = "calm-tool-row-binding";
  ui.setWidget(key, (tui) => {
    terminal = tui;
    visibility.set(tui, isActive);
    return { render: () => [], invalidate() {} };
  });
  ui.setWidget(key, undefined);
  return () => {
    if (terminal && visibility.get(terminal) === isActive) visibility.delete(terminal);
  };
}
