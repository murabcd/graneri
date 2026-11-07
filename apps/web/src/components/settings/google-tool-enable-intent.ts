/**
 * Google tool connection crosses a browser redirect, so the "enable this tool
 * for the workspace" step is recorded as an intent before OAuth and applied
 * only once the linked account actually carries the required scopes.
 */
import { z } from "zod";

const googleToolKindSchema = z.enum(["calendar", "drive"]);
export type GoogleToolKind = z.infer<typeof googleToolKindSchema>;

const googleToolEnableIntentSchema = z.object({
	workspaceId: z.string(),
	tool: googleToolKindSchema,
	createdAt: z.number(),
});
type GoogleToolEnableIntent = z.infer<typeof googleToolEnableIntentSchema>;

const STORAGE_KEY = "graneri.google-tool-enable-intents";
const INTENT_TTL_MS = 30 * 60 * 1000;

const readIntents = (): GoogleToolEnableIntent[] => {
	try {
		const parsed = z
			.array(googleToolEnableIntentSchema)
			.safeParse(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]"));
		const now = Date.now();
		return parsed.success
			? parsed.data.filter((intent) => now - intent.createdAt < INTENT_TTL_MS)
			: [];
	} catch {
		return [];
	}
};

const writeIntents = (intents: GoogleToolEnableIntent[]) => {
	try {
		if (intents.length === 0) {
			window.localStorage.removeItem(STORAGE_KEY);
			return;
		}
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify(intents));
	} catch {
		// Storage unavailable: the user can enable the tool again after OAuth.
	}
};

export const recordGoogleToolEnableIntent = (
	workspaceId: string,
	tool: GoogleToolKind,
) => {
	writeIntents([
		...readIntents().filter(
			(intent) => intent.workspaceId !== workspaceId || intent.tool !== tool,
		),
		{ workspaceId, tool, createdAt: Date.now() },
	]);
};

/** Removes and returns the pending tools for `workspaceId` that are now authorized. */
export const takeAuthorizedGoogleToolEnableIntents = (
	workspaceId: string,
	isAuthorized: (tool: GoogleToolKind) => boolean,
): GoogleToolKind[] => {
	const intents = readIntents();
	const ready = intents.filter(
		(intent) => intent.workspaceId === workspaceId && isAuthorized(intent.tool),
	);
	if (ready.length === 0) {
		return [];
	}
	const readyIntents = new Set(ready);
	writeIntents(intents.filter((intent) => !readyIntents.has(intent)));
	return ready.map((intent) => intent.tool);
};
