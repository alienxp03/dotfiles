// Pi Calm - persisted on/off preference.
//
// Copyright (c) 2026 Kun Chen. MIT License - see the LICENSE file in this directory.
//
// The preference lives in a plain local state file named "calm" directly under
// Pi's agent directory (~/.pi/agent by default, PI_CODING_AGENT_DIR when set).
// Only an explicit "off" disables Calm.

import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { defaultAnimation, isAnimationName, type AnimationName } from "./animation-themes.ts";

export function loadCalmPreference(): boolean {
  try {
    return readFileSync(join(getAgentDir(), "calm"), "utf8").trim() !== "off";
  } catch {
    return true;
  }
}

export function loadCalmTheme(): AnimationName {
  try {
    const value = readFileSync(join(getAgentDir(), "calm-theme"), "utf8").trim();
    if (isAnimationName(value)) return value;
  } catch {
    // A missing or unreadable preference uses the default.
  }
  return defaultAnimation;
}

export function persistCalmPreference(active: boolean): void {
  writePreference("calm", active ? "on" : "off");
}

export function persistCalmTheme(name: AnimationName): void {
  writePreference("calm-theme", name);
}

/**
 * Persist the preference atomically (unique temp file plus rename) so a
 * crashed write never leaves a truncated state file. A failure throws a clear
 * error naming the path so /calm can surface it instead of silently applying
 * a toggle that would not survive a restart.
 */
function writePreference(file: string, value: string): void {
  const path = join(getAgentDir(), file);
  try {
    mkdirSync(dirname(path), { recursive: true });
    const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporaryPath, value + "\n", {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      renameSync(temporaryPath, path);
    } finally {
      rmSync(temporaryPath, { force: true });
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Pi Calm could not persist its preference to ${path}: ${reason}`);
  }
}
