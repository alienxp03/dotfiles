import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ReadonlySessionManager,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";

type Direction = "bottom" | "top" | "left" | "right";

const DIRECTIONS: Direction[] = ["bottom", "top", "left", "right"];
const DIRECTION_ALIASES: Record<string, Direction> = {
	b: "bottom",
	bottom: "bottom",
	t: "top",
	top: "top",
	l: "left",
	left: "left",
	r: "right",
	right: "right",
};

function parseOptions(args: string): { direction: Direction; latest: boolean } | undefined {
	const tokens = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
	const latest = tokens[0] === "latest";
	if (latest) tokens.shift();
	const direction = DIRECTION_ALIASES[tokens[0] || "right"];
	if (!direction || tokens.length > 1) return undefined;
	return { direction, latest };
}

function getKittyLocation(direction: Direction): "hsplit" | "vsplit" {
	return direction === "top" || direction === "bottom" ? "hsplit" : "vsplit";
}

type CloneResult = {
	placementError?: string;
};

type HerdrResponse = {
	error?: { message?: string };
	result?: { pane?: { pane_id?: string } };
};

function getHerdrDirection(direction: Direction): "right" | "down" {
	return direction === "left" || direction === "right" ? "right" : "down";
}

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function runHerdr(
	pi: ExtensionAPI,
	args: string[],
	timeout: number,
): Promise<HerdrResponse> {
	const result = await pi.exec("herdr", args, { timeout });
	const output = result.stderr.trim() || result.stdout.trim();

	if (result.code !== 0) {
		let message = output;
		try {
			message = JSON.parse(output).error?.message || output;
		} catch {
			// Keep the raw CLI error when it is not JSON.
		}
		throw new Error(message || "Herdr API request failed");
	}

	try {
		const response = JSON.parse(result.stdout) as HerdrResponse;
		if (response.error?.message) throw new Error(response.error.message);
		return response;
	} catch (error) {
		if (error instanceof Error && error.message !== "Unexpected end of JSON input") {
			throw error;
		}
		throw new Error("Herdr returned an invalid response");
	}
}

function getCreatedPaneId(response: HerdrResponse): string {
	const paneId = response.result?.pane?.pane_id;
	if (!paneId) throw new Error("Herdr did not return the new pane ID");
	return paneId;
}

function getDirectionCompletions(prefix: string): AutocompleteItem[] | null {
	const normalizedPrefix = prefix.toLowerCase();
	const items = [...DIRECTIONS, "latest", ...DIRECTIONS.map(direction => `latest ${direction}`)]
		.map((value) => ({ value, label: value }));
	const filtered = items.filter((item) => item.value.startsWith(normalizedPrefix));
	return filtered.length > 0 ? filtered : null;
}

function getCloneBranch(
	sessionManager: ReadonlySessionManager,
	latest: boolean,
) {
	const entries = sessionManager.getBranch();
	if (latest) return entries;

	// A saved assistant message can be a tool call or an interrupted reply.
	// Only a successful final reply is a safe default checkpoint.
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry.type === "message" && entry.message.role === "assistant"
			&& entry.message.stopReason === "stop"
			&& !entry.message.content.some(block => block.type === "toolCall")) {
			return entries.slice(0, index + 1);
		}
	}
	return [];
}

async function cloneCurrentConversation(
	sessionManager: ReadonlySessionManager,
	entries = sessionManager.getBranch(),
): Promise<string> {
	const cwd = sessionManager.getCwd();
	const sessionDir = sessionManager.getSessionDir();
	const id = randomUUID();
	const timestamp = new Date().toISOString();
	const fileTimestamp = timestamp.replace(/[:.]/g, "-");
	const sessionPath = join(sessionDir, `${fileTimestamp}_${id}.jsonl`);
	const header = {
		type: "session",
		version: sessionManager.getHeader().version ?? 3,
		id,
		timestamp,
		cwd,
		parentSession: sessionManager.getSessionFile(),
	};
	const content = [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n";

	await mkdir(sessionDir, { recursive: true });
	await writeFile(sessionPath, content, { encoding: "utf8", flag: "wx" });
	return sessionPath;
}

async function cloneInKitty(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	direction: Direction,
	sessionPath: string,
): Promise<CloneResult> {
	const sourceWindowId = process.env.KITTY_WINDOW_ID;
	if (!sourceWindowId) throw new Error("KITTY_WINDOW_ID is not set");

	const launch = await pi.exec(
		"kitten",
		[
			"@",
			"launch",
			"--match",
			`window_id:${sourceWindowId}`,
			"--source-window",
			`id:${sourceWindowId}`,
			"--next-to",
			`id:${sourceWindowId}`,
			"--type=window",
			`--location=${getKittyLocation(direction)}`,
			"--bias=35",
			"--cwd",
			ctx.sessionManager.getCwd(),
			"--",
			"pi",
			"--session",
			sessionPath,
		],
		{ timeout: 5000 },
	);

	if (launch.code !== 0) {
		throw new Error(launch.stderr.trim() || "remote control failed");
	}

	const windowId = launch.stdout.trim().split(/\s+/).at(-1);
	if ((direction === "top" || direction === "left") && windowId && /^\d+$/.test(windowId)) {
		const move = await pi.exec(
			"kitten",
			["@", "action", "--match", `id:${windowId}`, "move_window_backward"],
			{ timeout: 5000 },
		);
		if (move.code !== 0) {
			return {
				placementError: move.stderr.trim() || "remote control failed",
			};
		}
	}

	return {};
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'"'"'`)}'`;
}

async function cloneInRex(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	direction: Direction,
	sessionPath: string,
	blockId: string,
): Promise<CloneResult> {
	const split = await pi.exec(
		"rex",
		[
			"split",
			// Rex resolves the owning session from the block ID.
			"-s",
			blockId,
			"-b",
			blockId,
			`--split=${direction === "top" ? "above" : direction === "bottom" ? "below" : direction}`,
			"--ratio",
			"35",
			"-c",
			ctx.sessionManager.getCwd(),
			"--",
			"pi",
			"--session",
			sessionPath,
		],
		{ timeout: 5000 },
	);
	if (split.code !== 0) {
		throw new Error(split.stderr.trim() || split.stdout.trim() || "Rex split failed");
	}
	return {};
}

async function cloneInCmux(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	direction: Direction,
	sessionPath: string,
): Promise<CloneResult> {
	const command = `cd -- ${shellQuote(ctx.sessionManager.getCwd())} && pi --session ${shellQuote(sessionPath)}`;
	const split = await pi.exec(
		process.env.CMUX_PI_CMUX_BIN || process.env.CMUX_BUNDLED_CLI_PATH || "cmux",
		[
			"new-split",
			direction === "top" ? "up" : direction === "bottom" ? "down" : direction,
			"--workspace",
			process.env.CMUX_WORKSPACE_ID!,
			"--surface",
			process.env.CMUX_SURFACE_ID!,
			"--command",
			command,
			"--focus",
			"true",
		],
		{ timeout: 5000 },
	);
	if (split.code !== 0) {
		throw new Error(split.stderr.trim() || split.stdout.trim() || "cmux split failed");
	}
	return {};
}

async function cloneInHerdr(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	direction: Direction,
	sessionPath: string,
): Promise<CloneResult> {
	const sourcePaneId = process.env.HERDR_PANE_ID;
	if (!sourcePaneId) throw new Error("HERDR_PANE_ID is not set");

	const split = await runHerdr(
		pi,
		[
			"pane",
			"split",
			"--pane",
			sourcePaneId,
			"--direction",
			getHerdrDirection(direction),
			// Herdr's ratio is the existing pane's share; Kitty's bias is the new pane's share.
			"--ratio",
			"0.65",
			"--focus",
			"--cwd",
			ctx.sessionManager.getCwd(),
		],
		5000,
	);
	const paneId = getCreatedPaneId(split);
	const agentName = `clone-${randomUUID().slice(0, 8)}`;

	await runHerdr(
		pi,
		[
			"agent",
			"start",
			agentName,
			"--kind",
			"pi",
			"--pane",
			paneId,
			"--timeout",
			"30000",
			"--",
			"--session",
			sessionPath,
		],
		35000,
	);

	if (direction === "top" || direction === "left") {
		try {
			await runHerdr(
				pi,
				[
					"pane",
					"swap",
					"--source-pane",
					paneId,
					"--target-pane",
					sourcePaneId,
				],
				5000,
			);
		} catch (error) {
			return { placementError: getErrorMessage(error) };
		}
	}

	return {};
}

export default function (pi: ExtensionAPI) {
	const cloneHandler = async (args: string, ctx: ExtensionCommandContext) => {
		const options = parseOptions(args);
		if (!options) {
			ctx.ui.notify("Usage: /kclone [latest] [bottom|top|left|right]", "error");
			return;
		}
		const { direction, latest } = options;

		const rexBlock = process.env.REX_BLOCK;
		if (process.env.REX_SESSION && !rexBlock) {
			ctx.ui.notify("/kclone could not find the current Rex block (REX_BLOCK is not set)", "error");
			return;
		}
		const rex = Boolean(rexBlock);
		const herdr = !rex && process.env.HERDR_ENV === "1";
		if (herdr && !process.env.HERDR_PANE_ID) {
			ctx.ui.notify("/kclone could not find the current Herdr pane", "error");
			return;
		}
		const cmux = !rex && !herdr && Boolean(process.env.CMUX_WORKSPACE_ID || process.env.CMUX_SURFACE_ID);
		if (cmux && (!process.env.CMUX_WORKSPACE_ID || !process.env.CMUX_SURFACE_ID)) {
			ctx.ui.notify("/kclone could not find the current cmux workspace and surface", "error");
			return;
		}
		if (!rex && !herdr && !cmux && !process.env.KITTY_WINDOW_ID) {
			ctx.ui.notify("/kclone requires Kitty, Herdr, cmux, or Rex", "error");
			return;
		}

		const entries = getCloneBranch(ctx.sessionManager, latest);
		if (!latest && entries.length === 0) {
			ctx.ui.notify("No completed reply to clone. Use /kclone latest for the current snapshot.", "warning");
			return;
		}
		// Launch with a session only, never a prompt or --continue.
		const sessionPath = await cloneCurrentConversation(ctx.sessionManager, entries);

		let cloneResult: CloneResult;
		try {
			cloneResult = rexBlock
				? await cloneInRex(pi, ctx, direction, sessionPath, rexBlock)
				: herdr
					? await cloneInHerdr(pi, ctx, direction, sessionPath)
					: cmux
						? await cloneInCmux(pi, ctx, direction, sessionPath)
						: await cloneInKitty(pi, ctx, direction, sessionPath);
		} catch (error) {
			// Rex, Herdr, or cmux may leave a pane running when startup times out.
			// Keep its session file available in that case.
			if (!rex && !herdr && !cmux) await rm(sessionPath, { force: true });
			ctx.ui.notify(
				`Could not open ${rex ? "Rex" : herdr ? "Herdr" : cmux ? "cmux" : "Kitty"} pane: ${getErrorMessage(error)}`,
				"error",
			);
			return;
		}

		if (cloneResult.placementError) {
			ctx.ui.notify(
				`Opened cloned conversation, but could not place it ${direction}: ${cloneResult.placementError}`,
				"warning",
			);
			return;
		}

		ctx.ui.notify(
			latest
				? `Cloned current snapshot ${direction} (live response not included). Files are shared.`
				: `Cloned through last completed reply ${direction}. Files are shared.`,
			"info",
		);
	};

	const command = {
		description: "Clone the current conversation into a Kitty, Herdr, cmux, or Rex pane",
		getArgumentCompletions: getDirectionCompletions,
		handler: cloneHandler,
	};
	pi.registerCommand("kclone", command);
}
