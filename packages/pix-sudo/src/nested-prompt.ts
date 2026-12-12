import { showOverlay } from "@xynogen/pix-pretty/gate-overlay";
import { icon } from "@xynogen/pix-pretty/icon-catalog";
import { getUnattendedMode } from "@xynogen/pix-runtime";
import type { ExtensionAPI, ExtensionContext } from "@xynogen/pix-runtime/host";

export const NESTED_SUDO_PROMPT_EVENT = "pix:sudo-prompt:v1";

export interface NestedSudoPrompt {
	kind: "approval" | "password";
	argv: readonly string[];
	cwd: string;
	signal: AbortSignal;
	answer?: Promise<boolean | string | undefined>;
}

function isNestedSudoPrompt(value: unknown): value is NestedSudoPrompt {
	if (!value || typeof value !== "object") return false;
	const candidate = value as Partial<NestedSudoPrompt>;
	return (
		(candidate.kind === "approval" || candidate.kind === "password") &&
		Array.isArray(candidate.argv) &&
		candidate.argv.every((arg) => typeof arg === "string") &&
		typeof candidate.cwd === "string" &&
		candidate.signal instanceof AbortSignal
	);
}

/** Quote each value without allowing a command to supply terminal control characters. */
function displayArgument(value: string): string {
	return JSON.stringify(value).replace(
		/[\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,
		(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);
}

/** Answer a local caller without launching a command or caching its password. */
export function registerNestedSudoPrompts(pi: Pick<ExtensionAPI, "on" | "events">): void {
	let context: ExtensionContext | undefined;
	let lifetime: AbortController | undefined;
	let busy = false;
	pi.on("session_start", (_event, ctx) => {
		lifetime?.abort();
		context = ctx.mode === "tui" && ctx.hasUI ? ctx : undefined;
		lifetime = context ? new AbortController() : undefined;
	});
	const stop = pi.events.on(NESTED_SUDO_PROMPT_EVENT, (value) => {
		if (!isNestedSudoPrompt(value) || value.answer) return;
		const ctx = context;
		const sessionSignal = lifetime?.signal;
		if (!ctx || !sessionSignal || busy || getUnattendedMode(pi.events) === "afk") return;
		const signal = AbortSignal.any([sessionSignal, value.signal]);
		if (signal.aborted) return;
		busy = true;
		value.answer = showOverlay(ctx.ui, {
			mode: value.kind === "approval" ? "confirm" : "password",
			title: value.kind === "approval" ? "Approve sudo command" : "Sudo authentication",
			state: { events: pi.events, source: "sudo_run" },
			icon: icon("lock"),
			signal,
			body: [
				`Command: sudo ${value.argv.map(displayArgument).join(" ")}`,
				`Directory: ${displayArgument(value.cwd)}`,
			],
		})
			.then((result) => {
				if (signal.aborted || result.action !== "approved") return undefined;
				if (value.kind === "approval") return true;
				return result.password;
			})
			.finally(() => {
				busy = false;
			});
	});
	pi.on("session_shutdown", () => {
		lifetime?.abort();
		context = undefined;
		stop();
	});
}
