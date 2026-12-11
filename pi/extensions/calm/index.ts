// Adapted from kunchenguid/dotfiles at 9a4a638, home/.pi/agent/extensions/calm (MIT).
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { createAnimationPreview } from "./lib/animation-preview.ts";
import {
  animationNames,
  animations,
  createAnimationWidget,
  defaultAnimation,
  isAnimationName,
  type AnimationName,
} from "./lib/animation-themes.ts";
import { bindCalmToolRows } from "./lib/tool-rows.ts";
import {
  loadCalmPreference,
  loadCalmTheme,
  persistCalmPreference,
  persistCalmTheme,
} from "./lib/preference.ts";

const animationKey = "calm-working-animation";

export default function (pi: ExtensionAPI) {
  let interactive = false;
  let active = false;
  let running = false;
  let selectedAnimation: AnimationName = defaultAnimation;
  let visibleAnimation: AnimationName | undefined;
  let unbindToolRows: (() => void) | undefined;

  function updateAnimation(ui: ExtensionUIContext) {
    const next = interactive && active && running ? selectedAnimation : undefined;
    if (next === visibleAnimation) return;
    visibleAnimation = next;
    ui.setWidget(animationKey, next ? (tui, theme) => createAnimationWidget(next, tui, theme) : undefined);
    ui.setWorkingVisible(!next);
  }

  pi.on("session_start", (_event, ctx) => {
    unbindToolRows?.();
    unbindToolRows = undefined;
    interactive = ctx.mode === "tui";
    active = loadCalmPreference();
    selectedAnimation = loadCalmTheme();
    if (!interactive) return;
    unbindToolRows = bindCalmToolRows(ctx.ui, () => interactive && active);
    ctx.ui.setHiddenThinkingLabel(active ? "" : undefined);
  });

  pi.on("agent_start", (_event, ctx) => {
    running = true;
    updateAnimation(ctx.ui);
  });

  pi.on("agent_settled", (_event, ctx) => {
    running = false;
    updateAnimation(ctx.ui);
  });

  pi.on("session_shutdown", (_event, ctx) => {
    interactive = false;
    running = false;
    unbindToolRows?.();
    unbindToolRows = undefined;
    updateAnimation(ctx.ui);
  });

  pi.registerCommand("calm-preview", {
    description: "Preview Calm themes and animation demos",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") return;
      await ctx.ui.custom<void>((tui, theme, _keys, done) =>
        createAnimationPreview(tui, theme, done),
      );
    },
  });

  pi.registerCommand("calm-theme", {
    description: "Choose the Calm animation",
    handler: async (args, ctx) => {
      let choice = args.trim().toLowerCase();
      if (!choice) {
        if (ctx.mode !== "tui") return;
        const selectedLabel = await ctx.ui.select(
          "Calm theme · Current: " + animations[selectedAnimation].label,
          animationNames.map((name) => animations[name].label),
        );
        if (!selectedLabel) return;
        choice = animationNames.find((name) => animations[name].label === selectedLabel) ?? "";
      }
      if (!isAnimationName(choice)) {
        ctx.ui.notify("Choose a Calm theme: " + animationNames.join(", "), "warning");
        return;
      }
      persistCalmTheme(choice);
      selectedAnimation = choice;
      updateAnimation(ctx.ui);
      ctx.ui.notify("Calm theme: " + animations[choice].label, "info");
    },
  });

  pi.registerCommand("calm", {
    description: "Toggle Calm mode and remember the choice for future Pi sessions",
    handler: async (_args, ctx) => {
      const next = !active;
      persistCalmPreference(next);
      active = next;
      if (interactive) {
        ctx.ui.setHiddenThinkingLabel(active ? "" : undefined);
        updateAnimation(ctx.ui);
      }
      ctx.ui.notify(active ? "Calm on" : "Calm off", "info");
    },
  });
}
