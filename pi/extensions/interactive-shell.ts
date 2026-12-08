/**
 * Interactive Shell Commands Extension
 *
 * Enables running interactive commands (vim, git rebase -i, htop, etc.)
 * with full terminal access. The TUI suspends while they run.
 *
 * Usage:
 *   pi -e examples/extensions/interactive-shell.ts
 *
 *   !vim file.txt        # Auto-detected as interactive
 *   !i any-command       # Force interactive mode with !i prefix
 *   !git rebase -i HEAD~3
 *   !htop
 *
 * Configuration via environment variables:
 *   INTERACTIVE_COMMANDS - Additional commands (comma-separated)
 *   INTERACTIVE_EXCLUDE  - Commands to exclude (comma-separated)
 *
 * Note: This only intercepts user `!` commands, not agent bash tool calls.
 * If the agent runs an interactive command, it will fail (which is fine).
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import {
	SessionManager,
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { prepareSessionMove } from "./interactive-shell/session-move.ts";

// Default interactive commands - editors, pagers, git ops, TUIs
const DEFAULT_INTERACTIVE_COMMANDS = [
	// Editors
	"vim",
	"vi",
	"nano",
	"emacs",
	"pico",
	"micro",
	"helix",
	"hx",
	"kak",
	// Pagers
	"less",
	"more",
	"most",
	// Git interactive
	"git commit",
	"git rebase",
	"git merge",
	"git cherry-pick",
	"git revert",
	"git add -p",
	"git add --patch",
	"git add -i",
	"git add --interactive",
	"git stash -p",
	"git stash --patch",
	"git reset -p",
	"git reset --patch",
	"git checkout -p",
	"git checkout --patch",
	"git difftool",
	"git mergetool",
	// System monitors
	"htop",
	"top",
	"btop",
	"glances",
	// File managers
	"ranger",
	"nnn",
	"lf",
	"mc",
	"vifm",
	// Git TUIs
	"tig",
	"gitui",
	// Fuzzy finders
	"fzf",
	"sk",
	// Remote sessions
	"ssh",
	"telnet",
	"mosh",
	// Database clients
	"psql",
	"mysql",
	"sqlite3",
	"mongosh",
	"redis-cli",
	// Kubernetes/Docker
	"kubectl edit",
	"kubectl exec -it",
	"docker exec -it",
	"docker run -it",
	// Other
	"tmux",
	"screen",
	"ncdu",
];

function getInteractiveCommands(): string[] {
	const additional =
		process.env.INTERACTIVE_COMMANDS?.split(",")
			.map((s) => s.trim())
			.filter(Boolean) ?? [];
	const excluded = new Set(process.env.INTERACTIVE_EXCLUDE?.split(",").map((s) => s.trim().toLowerCase()) ?? []);
	return [...DEFAULT_INTERACTIVE_COMMANDS, ...additional].filter((cmd) => !excluded.has(cmd.toLowerCase()));
}

function isInteractiveCommand(command: string): boolean {
	const trimmed = command.trim().toLowerCase();
	const commands = getInteractiveCommands();

	for (const cmd of commands) {
		const cmdLower = cmd.toLowerCase();
		// Match at start
		if (trimmed === cmdLower || trimmed.startsWith(`${cmdLower} `) || trimmed.startsWith(`${cmdLower}\t`)) {
			return true;
		}
		// Match after pipe: "cat file | less"
		const pipeIdx = trimmed.lastIndexOf("|");
		if (pipeIdx !== -1) {
			const afterPipe = trimmed.slice(pipeIdx + 1).trim();
			if (afterPipe === cmdLower || afterPipe.startsWith(`${cmdLower} `)) {
				return true;
			}
		}
	}
	return false;
}

async function runInteractiveCommand(
	command: string,
	ctx: ExtensionContext,
	env: NodeJS.ProcessEnv = process.env,
	cwd = ctx.cwd,
): Promise<number | null> {
	return ctx.ui.custom<number | null>((tui, _theme, _kb, done) => {
		// Stop TUI to release terminal
		tui.stop();

		// Clear screen
		process.stdout.write("\x1b[2J\x1b[H");

		// Run command with full terminal access
		const shell = process.env.SHELL || "/bin/sh";
		const result = spawnSync(shell, ["-c", command], {
			stdio: "inherit",
			cwd,
			env,
		});

		// Restart TUI
		tui.start();
		tui.requestRender(true);

		// Signal completion
		done(result.status);

		// Return empty component (immediately disposed since done() was called)
		return { render: () => [], invalidate: () => {} };
	});
}

async function runRexTerminal(pi: ExtensionAPI, ctx: ExtensionContext, command: string[], label: string): Promise<number> {
	const session = process.env.REX_SESSION!;
	const rex = async (args: string[]) => pi.exec("rex", args, { cwd: ctx.cwd });
	const inspect = await rex(["block", "inspect", process.env.REX_BLOCK!, "-s", session, "--json"]);
	if (inspect.code !== 0) throw new Error(inspect.stderr || "Could not locate the Rex pane.");
	const windowId = JSON.parse(inspect.stdout).block?.window_id;
	if (!windowId) throw new Error("The Rex pane has no window.");
	const created = await rex(["api", "call", "-s", session, "session.new_layer", JSON.stringify({
		window_id: windowId,
		bounds: [0.05, 0.05, 0.9, 0.9],
		focus: true,
		layout: { block: {
			flavor: "com.superlogical.terminal.shell",
			label,
			options: {
				cwd: ctx.cwd,
				command,
				// Keep the block until wait observes its exit, including fast failures.
				exit: { on_completion: false },
			},
		} },
	})]);
	if (created.code !== 0) throw new Error(created.stderr || "Could not open a Rex floating terminal.");
	const layer = JSON.parse(created.stdout);
	try {
		const result = await rex(["wait", layer.block_ids[0], "-s", session, "--json"]);
		if (result.code !== 0) ctx.ui.notify(result.stderr || `${label} closed or exited unsuccessfully.`, "warning");
		return result.code;
	} finally {
		await rex(["api", "call", "-s", session, "session.close_layer", JSON.stringify({ layer_id: layer.layer_id })]);
	}
}

async function runLazyGit(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<string | undefined> {
	const auxDir = join(ctx.cwd, "aux");
	mkdirSync(auxDir, { recursive: true });
	const tempDir = mkdtempSync(join(auxDir, "pi-lazygit-"));
	const newDirFile = join(tempDir, "newdir");

	try {
		const inRex = Boolean(process.env.REX_SESSION && process.env.REX_BLOCK);
		const exitCode = inRex
			? await runRexTerminal(pi, ctx, ["env", `LAZYGIT_NEW_DIR_FILE=${newDirFile}`, "lazygit"], "LazyGit")
			: await runInteractiveCommand("lazygit", ctx, {
				...process.env,
				LAZYGIT_NEW_DIR_FILE: newDirFile,
			});
		if (exitCode !== 0 || !existsSync(newDirFile)) return undefined;

		const newDir = readFileSync(newDirFile, "utf8").replace(/[\r\n]+$/, "");
		if (!newDir || !statSync(newDir).isDirectory()) return undefined;
		if (realpathSync(newDir) === realpathSync(ctx.cwd)) return undefined;
		return realpathSync(newDir);
	} finally {
		rmSync(tempDir, { recursive: true, force: true });
	}
}

async function getReviewCheckout(pi: ExtensionAPI, ctx: ExtensionContext): Promise<string | undefined> {
	const taskHome = join(homedir(), ".local/bin/task-home");
	const run = (args: string[]) => pi.exec(taskHome, args, { cwd: ctx.cwd, timeout: 5000 });
	const pin = await run(["get"]);
	if (pin.code === 0) return pin.stdout.replace(/\n$/, "");

	const result = await run(["list"]);
	const checkouts = [ ...new Set([ ctx.cwd, ...result.stdout.split("\n").filter(isAbsolute) ]) ];
	const enterPath = "Enter another checkout path…";
	const choice = await ctx.ui.select("Review checkout", [ ...checkouts, enterPath ]);
	if (!choice) return undefined;
	if (choice !== enterPath) return choice;

	const input = await ctx.ui.input("Git checkout path");
	if (!input) return undefined;
	const path = input.startsWith("~/") ? join(homedir(), input.slice(2)) : resolve(ctx.cwd, input);
	const saved = await run(["set", path]);
	if (saved.code !== 0) throw new Error(saved.stderr || "Could not set task home.");
	const selected = await run(["get"]);

	return selected.code === 0 ? selected.stdout.replace(/\n$/, "") : undefined;
}

export default function (pi: ExtensionAPI) {
	let lazyGitOpen = false;
	pi.registerCommand("lazygit-session", {
		description: "Open LazyGit and offer to move this session to its selected worktree",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui" || lazyGitOpen) return;
			lazyGitOpen = true;
			try {
				const newDir = await runLazyGit(pi, ctx);
				if (!newDir) return;
				if (!ctx.isIdle() || ctx.hasPendingMessages()) {
					ctx.ui.notify("Pi is busy. Session was not moved.", "warning");
					return;
				}
				const confirmed = await ctx.ui.confirm(
					"Move this session?",
					`From: ${ctx.cwd}\nTo: ${newDir}`,
				);
				if (!confirmed) return;
				if (!ctx.isIdle() || ctx.hasPendingMessages()) {
					ctx.ui.notify("Pi is busy. Session was not moved.", "warning");
					return;
				}
				const source = ctx.sessionManager.getSessionFile();
				if (!source || !existsSync(source)) {
					ctx.ui.notify("No saved session file. Send a message first, then try again.", "warning");
					return;
				}
				// Creating this manager computes Pi's default store without writing a session file.
				const targetDir = SessionManager.create(newDir).getSessionDir();
				const move = prepareSessionMove(source, targetDir, newDir);
				// Use only the fresh context after replacement. Keep both files on errors.
				const result = await ctx.switchSession(move.target, {
					withSession: async (next) => {
						try {
							move.complete();
							next.ui.notify(`Session moved to ${newDir}.`, "info");
						} catch (error) {
							next.ui.notify(`Session loaded. Could not remove the old file: ${String(error)}`, "warning");
						}
					},
				});
				if (result.cancelled) move.cancel();
			} catch (error) {
				ctx.ui.notify(`LazyGit: ${String(error)}`, "error");
			} finally {
				lazyGitOpen = false;
			}
		},
	});

	pi.registerShortcut("ctrl+g", {
		description: "Open LazyGit",
		handler: async (ctx) => {
			if (ctx.mode !== "tui") return;
			pi.sendUserMessage("/lazygit-session", { expandPromptTemplates: true });
		},
	});

	let tuicrOpen = false;
	async function openTuicr(ctx: ExtensionContext, pr: boolean) {
		if (ctx.mode !== "tui" || tuicrOpen) return;
		tuicrOpen = true;
		try {
			const inRex = Boolean(process.env.REX_SESSION && process.env.REX_BLOCK);
			if (!pr) {
				const cwd = inRex ? await getReviewCheckout(pi, ctx) : ctx.cwd;
				if (!cwd) return;
				const status = await runInteractiveCommand("tuicr --working-tree", ctx, process.env, cwd);
				if (status !== 0) ctx.ui.notify(`tuicr exited (status ${status ?? "unknown"}).`, "warning");
				return;
			}
			if (!inRex) {
				await runInteractiveCommand('tuicr pr "$(gh pr view --json number --jq .number)"', ctx);
				return;
			}
			const binary = await pi.exec("/usr/bin/which", ["tuicr"], { cwd: ctx.cwd });
			const executable = binary.stdout.replace(/\n$/, "");
			if (binary.code !== 0 || !isAbsolute(executable)) throw new Error("tuicr was not found on Pi's PATH.");
			const result = await pi.exec("gh", ["pr", "view", "--json", "number", "--jq", ".number"], { cwd: ctx.cwd });
			const number = result.stdout.trim();
			if (result.code !== 0 || !/^\d+$/.test(number)) {
				throw new Error(result.stderr || "Could not find the current PR.");
			}
			await runRexTerminal(pi, ctx, [executable, "pr", number], "tuicr PR");
		} catch (error) {
			ctx.ui.notify(`tuicr: ${String(error)}`, "error");
		} finally {
			tuicrOpen = false;
		}
	}
	pi.registerCommand("tuicr", {
		description: "Review working tree in tuicr",
		handler: async (_args, ctx) => openTuicr(ctx, false),
	});

	pi.registerShortcut("ctrl+t", {
		description: "Review working tree in tuicr",
		handler: async (ctx) => openTuicr(ctx, false),
	});

	pi.registerShortcut("ctrl+shift+t", {
		description: "Review current PR in tuicr",
		handler: async (ctx) => openTuicr(ctx, true),
	});

	// Ctrl+Q is unused by Pi on macOS and avoids Ctrl+I's terminal Tab byte.
	let neovimOpen = false;
	pi.registerShortcut("ctrl+q", {
		description: "Open Neovim",
		handler: async (ctx) => {
			if (ctx.mode !== "tui" || neovimOpen) return;
			neovimOpen = true;
			try {
				if (process.env.REX_SESSION && process.env.REX_BLOCK) {
					await runRexTerminal(pi, ctx, ["nvim"], "Neovim");
				} else {
					await runInteractiveCommand("nvim", ctx);
				}
			} catch (error) {
				ctx.ui.notify(`Neovim: ${String(error)}`, "error");
			} finally {
				neovimOpen = false;
			}
		},
	});

	pi.on("user_bash", async (event, ctx) => {
		let command = event.command;
		let forceInteractive = false;

		// Check for !i prefix (command comes without the leading !)
		// The prefix parsing happens before this event, so we check if command starts with "i "
		if (command.startsWith("i ") || command.startsWith("i\t")) {
			forceInteractive = true;
			command = command.slice(2).trim();
		}

		const shouldBeInteractive = forceInteractive || isInteractiveCommand(command);
		if (!shouldBeInteractive) {
			return; // Let normal handling proceed
		}

		// No UI available (print mode, RPC, etc.)
		if (ctx.mode !== "tui") {
			return {
				result: { output: "(interactive commands require TUI)", exitCode: 1, cancelled: false, truncated: false },
			};
		}

		// Run the command with full terminal access.
		const exitCode = await runInteractiveCommand(command, ctx);

		// Return result to prevent default bash handling
		const output =
			exitCode === 0
				? "(interactive command completed successfully)"
				: `(interactive command exited with code ${exitCode})`;

		return {
			result: {
				output,
				exitCode: exitCode ?? 1,
				cancelled: false,
				truncated: false,
			},
		};
	});
}
