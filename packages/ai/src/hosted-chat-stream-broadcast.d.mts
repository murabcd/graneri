import type {
	HostedStreamPosition,
	HostedStreamReplayUnavailableCode,
} from "./hosted-chat-stream-resume.mjs";

export declare const HOSTED_STREAM_MAX_REPLAY_BYTES: number;
export declare const HOSTED_STREAM_MAX_REPLAY_CHUNKS: number;
export declare const HOSTED_STREAM_MAX_SUBSCRIBERS: number;

export type HostedStreamSubscribeFailureReason =
	| HostedStreamReplayUnavailableCode
	| "stream_failed"
	| "subscriber_limit";

export type HostedStreamSubscription<Chunk> =
	| { ok: true; stream: ReadableStream<Chunk> }
	| { ok: false; reason: HostedStreamSubscribeFailureReason };

export type HostedChatStreamBroadcast = {
	readonly streamId: string;
	close(reason?: unknown): void;
	fail(error: unknown): void;
	isClosed(): boolean;
	start<Chunk>(stream: ReadableStream<Chunk>): ReadableStream<Chunk>;
	subscribe<Chunk>(
		position: HostedStreamPosition,
	): HostedStreamSubscription<Chunk>;
};

export declare const createHostedChatStreamBroadcast: () => HostedChatStreamBroadcast;
