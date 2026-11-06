export declare const HOSTED_STREAM_IDENTITY_CHUNK_TYPE: "data-hosted-stream";

export type HostedStreamPosition = {
	entryCount: number;
	deltaLength: number;
};

export type HostedStreamCursor = HostedStreamPosition & {
	deltaKey: string | null;
};

export type HostedStreamResumePoint = HostedStreamPosition & {
	streamId: string;
};

export type HostedStreamChunk = { type: string };

export type HostedStreamReplayUnavailableCode =
	| "invalid_position"
	| "replay_trimmed";

export declare const isHostedStreamReplayUnavailableCode: (
	code: string | null,
) => code is HostedStreamReplayUnavailableCode;

export declare const HOSTED_STREAM_START_CURSOR: Readonly<HostedStreamCursor>;

export declare const readHostedStreamDelta: (chunk: HostedStreamChunk) => {
	field: "delta" | "inputTextDelta";
	key: string;
	text: string;
} | null;

export declare const advanceHostedStreamCursor: (
	cursor: HostedStreamCursor,
	chunk: HostedStreamChunk,
) => HostedStreamCursor;

export type HostedStreamIdentityChunk = {
	type: typeof HOSTED_STREAM_IDENTITY_CHUNK_TYPE;
	data: { streamId: string };
	transient: true;
};

export declare const createHostedStreamIdentityChunk: (
	streamId: string,
) => HostedStreamIdentityChunk;

export declare const readHostedStreamIdentity: (
	chunk: HostedStreamChunk,
) => string | null;

export declare const withHostedStreamIdentity: <
	Chunk extends HostedStreamChunk,
>(
	streamId: string,
	stream: ReadableStream<Chunk>,
) => ReadableStream<Chunk | HostedStreamIdentityChunk>;

export declare const writeHostedStreamResumeParams: (
	searchParams: URLSearchParams,
	resumeFrom: HostedStreamResumePoint,
) => void;

export declare const readHostedStreamResumeParams: (
	searchParams: URLSearchParams,
) => { ok: true; resumeFrom: HostedStreamResumePoint | null } | { ok: false };
