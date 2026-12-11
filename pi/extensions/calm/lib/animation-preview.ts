import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, type Component, type TUI } from "@earendil-works/pi-tui";
import { bounce, place } from "./animation-frames.ts";
import { animationNames, animations } from "./animation-themes.ts";

type Preview = {
  name: string;
  draw: (width: number, frame: number) => string[];
};

const labelWidth = 15;
const demoIntervalMs = 120;

const previews: Preview[] = [
  {
    name: "Firefly",
    draw(width, frame) {
      const glow = ["·", "✧", "✦", "✧"][Math.floor(frame / 3) % 4];
      return [place("·".repeat(width), glow, bounce(frame, width - 1))];
    },
  },
  {
    name: "Train",
    draw(width, frame) {
      const distance = Math.max(0, width - 3);
      const leftbound = distance > 0 && frame % (2 * distance) >= distance;
      return [place("─".repeat(width), leftbound ? "◂▰▰" : "▰▰▸", bounce(frame, distance))];
    },
  },
  {
    name: "Paper plane",
    draw(width, frame) {
      const distance = Math.max(0, width - 3);
      const leftbound = distance > 0 && frame % (2 * distance) >= distance;
      const wing = frame % 4 < 2 ? "─" : "╌";
      const plane = leftbound ? "‹" + wing.repeat(2) : wing.repeat(2) + "›";
      return [place(" ".repeat(width), plane, bounce(frame, distance))];
    },
  },
  {
    name: "Marquee",
    draw(width, frame) {
      const bulbs = Math.ceil(width / 2);
      const firstLit = Math.floor(frame / 2) % bulbs;
      const row = Array.from({ length: bulbs }, (_, i) =>
        (i - firstLit + bulbs) % bulbs < 2 ? "●" : "○",
      ).join(" ");
      return [row.slice(0, width)];
    },
  },
  {
    name: "Pong",
    draw(width, frame) {
      const enclosed = width > 2;
      const courtWidth = enclosed ? width - 2 : width;
      const edge = enclosed ? "│" : "";
      const column = bounce(frame, courtWidth - 1);
      const ballRow = Math.floor(frame / 4) % 2;
      const court = " ".repeat(courtWidth);
      return [0, 1].map((row) => edge + (row === ballRow ? place(court, "●", column) : court) + edge);
    },
  },
];

export function createAnimationPreview(
  tui: TUI,
  theme: Theme,
  close: () => void,
): Component & { dispose(): void } {
  const started = performance.now();
  const timer = setInterval(() => tui.requestRender(), 40);
  timer.unref();

  return {
    render(width) {
      if (width <= 0) return [];
      const labels = Math.min(labelWidth, width - 1);
      const trackWidth = width - labels;
      const elapsed = performance.now() - started;
      const labelRows = (name: string, rows: string[]) =>
        rows.map((row, index) => {
          const label = index === 0 ? name.slice(0, Math.max(0, labels - 1)) : "";
          return theme.fg("muted", label.padEnd(labels)) + row;
        });
      const themeRows = animationNames.flatMap((name) => {
        const animation = animations[name];
        const label = name === "moon-over-ripple" ? "Moon + ripple" : animation.label;
        const frame = Math.floor(elapsed / animation.intervalMs);
        return labelRows(label, animation.draw(trackWidth, frame, theme));
      });
      const demoFrame = Math.floor(elapsed / demoIntervalMs);
      const demoRows = previews.flatMap(({ name, draw }) =>
        labelRows(name, draw(trackWidth, demoFrame).map((row) => theme.fg("accent", row))),
      );
      return [...themeRows, ...demoRows, truncateToWidth(theme.fg("muted", "Esc to close"), width)];
    },
    handleInput(data) {
      if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) close();
    },
    invalidate() {},
    dispose() {
      clearInterval(timer);
    },
  };
}
