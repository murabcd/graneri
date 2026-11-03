/**
 * Incremental active-stream parts protocol shared by the web persister and the
 * Convex snapshot store. While text streams, only the last text or reasoning
 * part grows, so a flush can send that suffix instead of every part.
 */

const isAppendablePart = (part) =>
	typeof part === "object" &&
	part !== null &&
	(part.type === "text" || part.type === "reasoning") &&
	typeof part.text === "string";

/** Index of the part that text appends may extend, or `undefined`. */
export const getAppendableActiveStreamPartIndex = (parts) => {
	const index = parts.length - 1;
	return index >= 0 && isAppendablePart(parts[index]) ? index : undefined;
};

const serializeWithoutText = (part) => JSON.stringify({ ...part, text: "" });

/**
 * Compares the last persisted parts with the latest parts. Returns `append`
 * only when every earlier part is unchanged and the last text or reasoning
 * part grew by a suffix with no other field change; anything else is a
 * structural `replace`.
 */
export const diffActiveStreamParts = (previous, next) => {
	if (!previous || previous.length !== next.length) {
		return { kind: "replace" };
	}
	const index = getAppendableActiveStreamPartIndex(next);
	if (index === undefined) {
		return JSON.stringify(previous) === JSON.stringify(next)
			? { kind: "unchanged" }
			: { kind: "replace" };
	}
	for (let partIndex = 0; partIndex < index; partIndex += 1) {
		if (
			JSON.stringify(previous[partIndex]) !== JSON.stringify(next[partIndex])
		) {
			return { kind: "replace" };
		}
	}
	const before = previous[index];
	const after = next[index];
	if (
		!isAppendablePart(before) ||
		!after.text.startsWith(before.text) ||
		serializeWithoutText(before) !== serializeWithoutText(after)
	) {
		return { kind: "replace" };
	}
	const delta = after.text.slice(before.text.length);
	return delta ? { kind: "append", index, delta } : { kind: "unchanged" };
};

/**
 * Mutation fields for the parts half of one flush: nothing when unchanged,
 * the appended suffix for text-only growth, and every part otherwise.
 */
export const createActiveStreamPartsUpdate = (previous, next) => {
	const diff = diffActiveStreamParts(previous, next);
	if (diff.kind === "unchanged") {
		return null;
	}
	if (diff.kind === "append") {
		return { partsTextAppend: { index: diff.index, delta: diff.delta } };
	}
	return { partsJson: JSON.stringify(next) };
};

/** Rebuilds the latest parts from a structural snapshot plus appended text. */
export const applyActiveStreamPartsTextAppend = (parts, index, text) => {
	if (!text) {
		return parts;
	}
	if (getAppendableActiveStreamPartIndex(parts) !== index) {
		throw new Error("Active stream text append targets a non-text part.");
	}
	const next = [...parts];
	next[index] = { ...parts[index], text: `${parts[index].text}${text}` };
	return next;
};
