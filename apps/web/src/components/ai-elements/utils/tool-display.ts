import type { JSONValue } from "ai";

const TOOL_NAME_PREFIX_PATTERN = /^tool-/u;
const TOOL_NAME_SEPARATORS_PATTERN = /[_-]+/gu;
const WHITESPACE_RUN_PATTERN = /\s+/gu;

export const getReadableToolName = (name: string) =>
	name
		.trim()
		.replace(TOOL_NAME_PREFIX_PATTERN, "")
		.replace(TOOL_NAME_SEPARATORS_PATTERN, " ")
		.replace(WHITESPACE_RUN_PATTERN, " ")
		.trim();

export const getToolDisplayName = (name: string) => {
	const readableName = getReadableToolName(name);
	return readableName
		? `${readableName.charAt(0).toUpperCase()}${readableName.slice(1)}`
		: "";
};

export const formatElapsedTime = (ms: number) => {
	if (!Number.isFinite(ms) || ms <= 0) {
		return "";
	}

	if (ms < 1000) {
		return `${Math.max(1, Math.round(ms))}ms`;
	}

	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) {
		return `${seconds}s`;
	}

	const minutes = Math.floor(seconds / 60);
	const remainingSeconds = seconds % 60;

	return remainingSeconds === 0
		? `${minutes}m`
		: `${minutes}m ${remainingSeconds}s`;
};

export const formatToolPayload = (value: JSONValue | undefined) => {
	if (value === undefined || value === null || value === "") {
		return "";
	}

	if (typeof value === "string") {
		return value;
	}

	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
};
