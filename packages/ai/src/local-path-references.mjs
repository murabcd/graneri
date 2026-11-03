const LOCAL_PATH_PATTERN =
	/(file:\/\/\/(?:\\.|[^\s<>"'`)\]}])+|\/(?:Users|home|Volumes|private|tmp|var|opt|srv|mnt|media)\/(?:\\.|[^\s<>"'`)\]}])+|[A-Za-z]:[\\/](?:\\.|[^\s<>"'`)\]}])+|\\\\[^\\/\s<>"'`)\]}]+[\\/][^\\/\s<>"'`)\]}]+(?:[\\/](?:\\.|[^\s<>"'`)\]}])*)?)/gu;

const TRAILING_PUNCTUATION_PATTERN = /[.,;:!?]+$/u;
const TRAILING_CLOSING_BRACKETS_PATTERN = /[)\]}]+$/u;
const ESCAPED_CHARACTER_PATTERN = /\\(.)/gu;
const WINDOWS_DRIVE_PATH_PATTERN = /^[A-Za-z]:[\\/]/u;

const trimTrailingPunctuation = (value) =>
	value
		.replace(TRAILING_PUNCTUATION_PATTERN, "")
		.replace(TRAILING_CLOSING_BRACKETS_PATTERN, "");

const parseLocalPathReference = (value) => {
	const trimmed = trimTrailingPunctuation(value.trim()).replace(
		ESCAPED_CHARACTER_PATTERN,
		"$1",
	);

	if (!trimmed) {
		return null;
	}

	try {
		if (trimmed.startsWith("file://")) {
			const url = new URL(trimmed);
			return decodeURIComponent(url.pathname);
		}
	} catch {
		return null;
	}

	if (WINDOWS_DRIVE_PATH_PATTERN.test(trimmed) || trimmed.startsWith("\\\\")) {
		return trimmed.replaceAll("\\", "/");
	}

	return trimmed.startsWith("/") ? trimmed : null;
};

export const extractLocalPathReferences = (text) =>
	Array.from(text.matchAll(LOCAL_PATH_PATTERN), (match) =>
		parseLocalPathReference(match[0]),
	).filter(Boolean);

export const extractTextFromUIMessage = (message) => {
	if (!message || typeof message !== "object") {
		return "";
	}

	if (typeof message.content === "string") {
		return message.content;
	}

	if (!Array.isArray(message.parts)) {
		return "";
	}

	return message.parts
		.map((part) =>
			part && part.type === "text" && typeof part.text === "string"
				? part.text
				: "",
		)
		.join("\n");
};
