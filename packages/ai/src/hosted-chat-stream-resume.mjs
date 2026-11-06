import { z } from "zod";

// Hosted stream resume protocol shared by the producer's replay log and the
// renderer transport. Both sides count positions with the same coalescing rule,
// so a client cursor names exactly the replay entry the server holds.

export const HOSTED_STREAM_IDENTITY_CHUNK_TYPE = "data-hosted-stream";

// Adjacent deltas for the same part coalesce into one entry. Delta lengths are
// JavaScript string lengths on both sides.
const deltaFieldByChunkType = {
	"reasoning-delta": "delta",
	"text-delta": "delta",
	"tool-input-delta": "inputTextDelta",
};

// Resume positions the live broadcast can no longer serve. The reply is still
// running and will be saved, so a client waits for the persisted result.
const replayUnavailableCodes = new Set(["invalid_position", "replay_trimmed"]);

export const isHostedStreamReplayUnavailableCode = (code) =>
	replayUnavailableCodes.has(code);

export const HOSTED_STREAM_START_CURSOR = Object.freeze({
	deltaKey: null,
	deltaLength: 0,
	entryCount: 0,
});

export const readHostedStreamDelta = (chunk) => {
	const field = deltaFieldByChunkType[chunk.type];
	const partId = chunk.id ?? chunk.toolCallId;
	const text = field ? chunk[field] : undefined;
	if (typeof text !== "string" || !partId) {
		return null;
	}
	return { field, key: `${chunk.type}:${partId}`, text };
};

export const advanceHostedStreamCursor = (cursor, chunk) => {
	const delta = readHostedStreamDelta(chunk);
	if (delta && delta.key === cursor.deltaKey) {
		return {
			...cursor,
			deltaLength: cursor.deltaLength + delta.text.length,
		};
	}
	return {
		deltaKey: delta?.key ?? null,
		deltaLength: delta?.text.length ?? 0,
		entryCount: cursor.entryCount + 1,
	};
};

export const createHostedStreamIdentityChunk = (streamId) => ({
	type: HOSTED_STREAM_IDENTITY_CHUNK_TYPE,
	data: { streamId },
	transient: true,
});

const hostedStreamIdentitySchema = z.object({
	type: z.literal(HOSTED_STREAM_IDENTITY_CHUNK_TYPE),
	data: z.object({ streamId: z.string().min(1) }),
});

export const readHostedStreamIdentity = (chunk) => {
	const parsed = hostedStreamIdentitySchema.safeParse(chunk);
	return parsed.success ? parsed.data.data.streamId : null;
};

// Every hosted SSE response starts with the identity of the broadcast it
// serves, so the client can resume that exact stream after a disconnect.
export const withHostedStreamIdentity = (streamId, stream) => {
	const reader = stream.getReader();
	let sentIdentity = false;
	return new ReadableStream(
		{
			async pull(controller) {
				if (!sentIdentity) {
					sentIdentity = true;
					controller.enqueue(createHostedStreamIdentityChunk(streamId));
					return;
				}
				const { done, value } = await reader.read();
				if (done) {
					controller.close();
					return;
				}
				controller.enqueue(value);
			},
			cancel(reason) {
				return reader.cancel(reason);
			},
		},
		{ highWaterMark: 0 },
	);
};

const resumeParamNames = {
	deltaLength: "resumeDeltaLength",
	entryCount: "resumeEntryCount",
	streamId: "resumeStreamId",
};

const hostedStreamResumePointSchema = z.object({
	deltaLength: z.coerce.number().int().nonnegative(),
	entryCount: z.coerce.number().int().nonnegative(),
	streamId: z.string().min(1),
});

export const writeHostedStreamResumeParams = (searchParams, resumeFrom) => {
	searchParams.set(resumeParamNames.streamId, resumeFrom.streamId);
	searchParams.set(resumeParamNames.entryCount, String(resumeFrom.entryCount));
	searchParams.set(
		resumeParamNames.deltaLength,
		String(resumeFrom.deltaLength),
	);
};

export const readHostedStreamResumeParams = (searchParams) => {
	const values = Object.fromEntries(
		Object.entries(resumeParamNames).map(([key, name]) => [
			key,
			searchParams.get(name),
		]),
	);
	if (Object.values(values).every((value) => value === null)) {
		return { ok: true, resumeFrom: null };
	}
	const parsed = hostedStreamResumePointSchema.safeParse(values);
	return parsed.success ? { ok: true, resumeFrom: parsed.data } : { ok: false };
};
