import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { drawFireflies } from "./animation-frames.ts";

const yellow = "\x1b[33m";
const blue = "\x1b[34m";
const resetForeground = "\x1b[39m";
const comet = "·‧•✦";
const wave = "▁▁▂▂▃▄▃▂▂▁▁";
const wavelength = 36;

function drawRipple(width: number, frame: number) {
  const phase = frame % wavelength;
  let water = "";
  for (let column = 0; column < width; column++) {
    water += wave[(column + wavelength - phase) % wavelength] ?? "▁";
  }
  return water;
}

type Animation = {
  label: string;
  intervalMs: number;
  draw(width: number, frame: number, theme: Theme): string[];
};

export const animations = {
  comet: {
    label: "Comet",
    intervalMs: 95,
    draw(width, frame, theme) {
      const head = frame % (width + comet.length - 1);
      const start = head - comet.length + 1;
      const tail = comet.slice(Math.max(0, -start), Math.min(comet.length - 1, width - start));
      const tip = head < width ? theme.fg("accent", "✦") : "";
      return [" ".repeat(Math.max(0, start)) + theme.fg("muted", tail) + tip];
    },
  },
  ripple: {
    label: "Ripple",
    intervalMs: 130,
    draw(width, frame, theme) {
      return [theme.fg("muted", drawRipple(width, frame))];
    },
  },
  "moon-over-ripple": {
    label: "Yellow moon over blue ripple",
    intervalMs: 130,
    draw(width, frame) {
      const moonColumn = Math.floor((width - 1) * 0.7);
      return [
        " ".repeat(moonColumn) + yellow + "☾" + resetForeground,
        blue + drawRipple(width, frame) + resetForeground,
      ];
    },
  },
  fireflies: {
    label: "Fireflies",
    intervalMs: 120,
    draw(width, frame) {
      return drawFireflies(width, frame).map((row) => yellow + row + resetForeground);
    },
  },
} satisfies Record<string, Animation>;

export type AnimationName = keyof typeof animations;
export const defaultAnimation = "comet";
export const animationNames = Object.keys(animations) as AnimationName[];

export function isAnimationName(value: string): value is AnimationName {
  return Object.hasOwn(animations, value);
}

export function createAnimationWidget(
  name: AnimationName,
  tui: TUI,
  theme: Theme,
): Component & { dispose(): void } {
  const animation = animations[name];
  let frame = 0;
  const timer = setInterval(() => {
    frame += 1;
    tui.requestRender();
  }, animation.intervalMs);
  timer.unref();
  return {
    render: (width) => width > 0 ? animation.draw(width, frame, theme) : [],
    invalidate() {},
    dispose() {
      clearInterval(timer);
    },
  };
}
