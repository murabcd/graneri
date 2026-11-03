import { type Infer, v } from "convex/values";

/**
 * Incremental active stream body. Text and the parts tail are append-only;
 * the parts snapshot is rewritten only on structural changes. The latest
 * parts are the snapshot with the tail appended to `appendablePartIndex`.
 */
export const activeStreamContentValidator = v.object({
	textId: v.id("chatContents"),
	partsId: v.id("chatContents"),
	partsTailId: v.id("chatContents"),
	appendablePartIndex: v.optional(v.number()),
	hasText: v.boolean(),
	hasParts: v.boolean(),
});

export type ActiveStreamContent = Infer<typeof activeStreamContentValidator>;

/** One incremental flush; see `appendAssistantRunStream`. */
export const activeStreamAppendFields = {
	delta: v.optional(v.string()),
	partsJson: v.optional(v.string()),
	partsTextAppend: v.optional(
		v.object({ index: v.number(), delta: v.string() }),
	),
};

const activeStreamAppendValidator = v.object(activeStreamAppendFields);
export type ActiveStreamAppend = Infer<typeof activeStreamAppendValidator>;
