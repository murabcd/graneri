import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
	CHAT_PAYLOAD_CHUNK_CHARACTERS,
	type ChatPayloadReference,
	MAX_CHAT_PAYLOAD_BYTES,
	MAX_CHAT_PAYLOAD_CHUNKS,
} from "./chatPayloadModel";

const listChunks = (ctx: QueryCtx | MutationCtx, key: string) =>
	ctx.db
		.query("chatPayloadChunks")
		.withIndex("by_key_and_sequence", (q) => q.eq("key", key))
		.take(MAX_CHAT_PAYLOAD_CHUNKS + 1);

/** Caller owns the parent record and authorizes access before reading. */
const assemblePayload = (
	reference: ChatPayloadReference,
	chunks: Awaited<ReturnType<typeof listChunks>>,
) => {
	if (
		chunks.length !== reference.chunkCount ||
		chunks.some((chunk, sequence) => chunk.sequence !== sequence)
	) {
		throw new ConvexError({
			code: "CHAT_PAYLOAD_INCOMPLETE",
			message: "The saved chat content is incomplete.",
		});
	}
	return chunks.map((chunk) => chunk.content).join("");
};

export const readChatPayload = async (
	ctx: QueryCtx | MutationCtx,
	reference: ChatPayloadReference,
) => assemblePayload(reference, await listChunks(ctx, reference.key));

/** Transform and replace with one chunk read in the owning transaction. */
export const updateChatPayload = async (
	ctx: MutationCtx,
	reference: ChatPayloadReference,
	transform: (content: string) => string | Promise<string>,
) => {
	const existing = await listChunks(ctx, reference.key);
	const next = await transform(assemblePayload(reference, existing));
	return await writeChunks(ctx, reference.key, next, existing);
};

/** Replace the payload atomically with its parent. Unchanged chunks stay put. */
export const writeChatPayload = async (
	ctx: MutationCtx,
	key: string,
	content: string,
): Promise<ChatPayloadReference> =>
	writeChunks(ctx, key, content, await listChunks(ctx, key));

/** Splits content into chunk strings without cutting a surrogate pair. */
const splitChunks = (content: string) => {
	const chunks: string[] = [];
	for (let start = 0; start < content.length; ) {
		let end = Math.min(start + CHAT_PAYLOAD_CHUNK_CHARACTERS, content.length);
		// Convex strings must be valid Unicode: never cut a surrogate pair.
		const lastCodeUnit = content.charCodeAt(end - 1);
		if (
			end < content.length &&
			lastCodeUnit >= 0xd800 &&
			lastCodeUnit <= 0xdbff
		) {
			end -= 1;
		}
		chunks.push(content.slice(start, end));
		start = end;
	}
	return chunks;
};

const requireWithinPayloadLimit = (byteLength: number) => {
	if (byteLength > MAX_CHAT_PAYLOAD_BYTES) {
		throw new ConvexError({
			code: "CHAT_PAYLOAD_TOO_LARGE",
			message: "Chat content exceeds the 4 MiB payload limit.",
			actualBytes: byteLength,
			maxBytes: MAX_CHAT_PAYLOAD_BYTES,
		});
	}
};

const writeChunks = async (
	ctx: MutationCtx,
	key: string,
	content: string,
	existing: Awaited<ReturnType<typeof listChunks>>,
): Promise<ChatPayloadReference> => {
	const byteLength = new TextEncoder().encode(content).byteLength;
	requireWithinPayloadLimit(byteLength);
	const chunks = splitChunks(content);
	for (const [sequence, chunkContent] of chunks.entries()) {
		const chunk = { key, sequence, content: chunkContent };
		const previous = existing[sequence];
		if (!previous) {
			await ctx.db.insert("chatPayloadChunks", chunk);
		} else if (
			previous.content !== chunk.content ||
			previous.sequence !== chunk.sequence
		) {
			await ctx.db.replace(previous._id, chunk);
		}
	}
	for (const stale of existing.slice(chunks.length))
		await ctx.db.delete(stale._id);
	return { key, chunkCount: chunks.length, byteLength };
};

/**
 * Appends without reading earlier chunks: only the last chunk is read and
 * rewritten, so the cost is bounded by the suffix plus one chunk. Earlier
 * chunks stay full, which keeps the chunk-count bound of full writes.
 */
export const appendChatPayload = async (
	ctx: MutationCtx,
	reference: ChatPayloadReference,
	suffix: string,
): Promise<ChatPayloadReference> => {
	if (!suffix) return reference;
	const byteLength =
		reference.byteLength + new TextEncoder().encode(suffix).byteLength;
	requireWithinPayloadLimit(byteLength);
	const lastSequence = reference.chunkCount - 1;
	const last =
		lastSequence < 0
			? null
			: await ctx.db
					.query("chatPayloadChunks")
					.withIndex("by_key_and_sequence", (q) =>
						q.eq("key", reference.key).eq("sequence", lastSequence),
					)
					.unique();
	if (lastSequence >= 0 && !last) {
		throw new ConvexError({
			code: "CHAT_PAYLOAD_INCOMPLETE",
			message: "The saved chat content is incomplete.",
		});
	}
	const firstSequence = last ? lastSequence : 0;
	const chunks = splitChunks(`${last?.content ?? ""}${suffix}`);
	for (const [offset, content] of chunks.entries()) {
		const chunk = {
			key: reference.key,
			sequence: firstSequence + offset,
			content,
		};
		if (offset === 0 && last) {
			await ctx.db.replace(last._id, chunk);
		} else {
			await ctx.db.insert("chatPayloadChunks", chunk);
		}
	}
	return {
		key: reference.key,
		chunkCount: firstSequence + chunks.length,
		byteLength,
	};
};

export const deleteChatPayload = async (
	ctx: MutationCtx,
	reference: ChatPayloadReference,
) => {
	for (const chunk of await listChunks(ctx, reference.key)) {
		await ctx.db.delete(chunk._id);
	}
};
