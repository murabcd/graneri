import type { UIMessage } from "ai";
import type { HostedStreamSubscription } from "./hosted-chat-stream-broadcast.mjs";
import type { HostedStreamPosition } from "./hosted-chat-stream-resume.mjs";
import type { HostedTurnInputBuffer } from "./hosted-chat-turn-input-buffer.mjs";

export declare const HOSTED_ACTIVE_STREAM_FLUSH_INTERVAL_MS = 250;

export type HostedActiveToolCallStatus = "completed" | "failed" | "denied";

export type HostedSteerAcceptance<QueuedMessageId extends string = string> = {
	queuedMessageId: QueuedMessageId;
	claimVersion: number;
	messageId: string;
};

export type HostedActiveToolCallStart = {
	toolCallId: string;
	toolName: string;
	input?: unknown;
};

export type HostedActiveToolCallFinish = {
	toolCallId: string;
	status: HostedActiveToolCallStatus;
	output?: unknown;
	errorText?: string;
};

export type HostedActiveStreamGenerationTransition<
	QueuedMessageId extends string = string,
> = {
	nextAssistantMessageId: string;
	orderedMessageIds: string[];
	completedAssistantMessages: UIMessage[];
	activeAssistantMessage: UIMessage | null;
	steerAcceptances: HostedSteerAcceptance<QueuedMessageId>[];
};

export type HostedActiveStreamPersister<
	RunId extends string = string,
	QueuedMessageId extends string = string,
> = {
	readonly failure: Error | null;
	readonly messageId: string;
	readonly responseMessage: UIMessage;
	readonly runId: RunId;
	start(): Promise<void>;
	append(delta: string): void;
	replaceParts(parts: UIMessage["parts"]): void;
	startToolCall(args: HostedActiveToolCallStart): Promise<void>;
	finishToolCall(args: HostedActiveToolCallFinish): Promise<void>;
	transitionGeneration(
		args: HostedActiveStreamGenerationTransition<QueuedMessageId>,
	): Promise<void>;
	flush(): Promise<void>;
	closePersistence(): Promise<void>;
	discardPending(): void;
};

export type HostedActiveStreamCallbacks<
	WorkspaceId extends string,
	RunId extends string,
	QueuedMessageId extends string = string,
> = {
	updateActiveStream: (args: {
		workspaceId: WorkspaceId;
		chatId: string;
		runId: RunId;
		assistantMessageId: string;
		delta?: string;
		partsJson?: string;
		partsTextAppend?: { index: number; delta: string };
	}) => Promise<unknown>;
	startActiveStream: (args: {
		workspaceId: WorkspaceId;
		chatId: string;
		runId: RunId;
	}) => Promise<unknown>;
	startActiveStreamToolCall: (args: {
		workspaceId: WorkspaceId;
		chatId: string;
		runId: RunId;
		assistantMessageId: string;
		toolCallId: string;
		toolName: string;
		inputJson?: string;
	}) => Promise<unknown>;
	finishActiveStreamToolCall: (args: {
		workspaceId: WorkspaceId;
		chatId: string;
		runId: RunId;
		assistantMessageId: string;
		toolCallId: string;
		status: HostedActiveToolCallStatus;
		outputJson?: string;
		errorText?: string;
	}) => Promise<unknown>;
	transitionActiveStreamGeneration: (
		args: HostedActiveStreamGenerationTransition<QueuedMessageId> & {
			workspaceId: WorkspaceId;
			chatId: string;
			runId: RunId;
			assistantMessageId: string;
		},
	) => Promise<unknown>;
};

export declare const createHostedActiveStreamKey: <
	WorkspaceId extends string,
>(args: {
	workspaceId: WorkspaceId;
	chatId: string;
}) => string;

export declare class HostedActiveChatStreamPersister<
	WorkspaceId extends string,
	RunId extends string,
	QueuedMessageId extends string = string,
> implements HostedActiveStreamPersister<RunId, QueuedMessageId>
{
	constructor(
		args: HostedActiveStreamCallbacks<WorkspaceId, RunId, QueuedMessageId> & {
			workspaceId: WorkspaceId;
			chatId: string;
			messageId: string;
			runId: RunId;
		},
	);
	get failure(): Error | null;
	get messageId(): string;
	get responseMessage(): UIMessage;
	get runId(): RunId;
	start(): Promise<void>;
	append(delta: string): void;
	replaceParts(parts: UIMessage["parts"]): void;
	startToolCall(args: HostedActiveToolCallStart): Promise<void>;
	finishToolCall(args: HostedActiveToolCallFinish): Promise<void>;
	transitionGeneration(
		args: HostedActiveStreamGenerationTransition<QueuedMessageId>,
	): Promise<void>;
	flush(): Promise<void>;
	closePersistence(): Promise<void>;
	discardPending(): void;
}

export type HostedSteerGenerationBoundary<
	QueuedMessageId extends string = string,
> = {
	consumed: Array<{ input: UIMessage[]; stepNumber: number }>;
	pending: UIMessage[];
	steerAcceptances: HostedSteerAcceptance<QueuedMessageId>[];
};

export type HostedDurableStopBoundary<QueuedMessageId extends string = string> =
	Readonly<
		HostedSteerGenerationBoundary<QueuedMessageId> & { preparedAt: number }
	>;

export type HostedActiveStreamSession<
	RunId extends string = string,
	QueuedMessageId extends string = string,
> = {
	abort(reason?: unknown): void;
	abortSignal: AbortSignal;
	acceptSteeredUserMessage(
		message: UIMessage,
		acceptance?: HostedSteerAcceptance<QueuedMessageId>,
	): boolean;
	closeSteeredUserMessageAcceptance(): void;
	openSteeredUserMessageAcceptance(): void;
	reserveSteeredUserMessageAcceptance(): {
		accept(
			message: UIMessage,
			acceptance?: HostedSteerAcceptance<QueuedMessageId>,
		): boolean;
		release(): void;
	} | null;
	persister: HostedActiveStreamPersister<RunId, QueuedMessageId>;
	streamKey: string;
	turnInput: HostedTurnInputBuffer;
	start(): Promise<void>;
	isBroadcastClosed(): boolean;
	cleanup(): void;
	supersede(
		targetSession: HostedActiveStreamSession<RunId, QueuedMessageId>,
	): void;
	beginDurableStop(): void;
	failDurableStop(): void;
	commitDurableStop(): void;
	prepareDurableStopBoundary(): HostedDurableStopBoundary<QueuedMessageId>;
	readonly streamId: string;
	subscribe<Chunk extends { type: string }>(
		position: HostedStreamPosition,
	): HostedStreamSubscription<Chunk>;
	takePendingSteeredUserMessages(stepNumber: number): UIMessage[];
	takeSteeredUserMessageGenerationBoundary(): HostedSteerGenerationBoundary<QueuedMessageId>;
	transferPendingInputTo(
		targetSession: HostedActiveStreamSession<RunId, QueuedMessageId>,
	): void;
	waitForSteeredUserMessageReservations(): Promise<void>;
	startBroadcast<Chunk extends { type: string }>(
		stream: ReadableStream<Chunk>,
	): ReadableStream<Chunk>;
};

export declare const getLiveHostedActiveStreamSession: <
	RunId extends string,
	QueuedMessageId extends string,
>(args: {
	activeStreamSessions: ReadonlyMap<
		string,
		HostedActiveStreamSession<RunId, QueuedMessageId>
	>;
	chatId: string;
	run: { _id: RunId; assistantMessageId: string };
	workspaceId: string;
}) => HostedActiveStreamSession<RunId, QueuedMessageId> | null;

export declare const createHostedActiveStreamSession: <
	RunId extends string = string,
	QueuedMessageId extends string = string,
>(args: {
	controllers: Map<string, HostedActiveStreamSession<RunId, QueuedMessageId>>;
	persister: HostedActiveStreamPersister<RunId, QueuedMessageId>;
	streamKey: string;
	turnInput: HostedTurnInputBuffer;
}) => HostedActiveStreamSession<RunId, QueuedMessageId>;

export declare const createHostedActiveChatStreamSession: <
	WorkspaceId extends string,
	RunId extends string,
	QueuedMessageId extends string = string,
>(args: {
	callbacks: HostedActiveStreamCallbacks<WorkspaceId, RunId, QueuedMessageId>;
	chatId: string;
	controllers: Map<string, HostedActiveStreamSession<RunId, QueuedMessageId>>;
	messageId?: string;
	runId: RunId;
	workspaceId: WorkspaceId;
}) => HostedActiveStreamSession<RunId, QueuedMessageId>;

export declare const pipeHostedActiveStreamEvents: <
	Chunk extends { type: string },
>(args: {
	onError: (error: unknown) => Promise<void>;
	onFlush: () => Promise<void>;
	persister: Pick<
		HostedActiveStreamPersister,
		"append" | "startToolCall" | "finishToolCall"
	>;
	stream: ReadableStream<Chunk>;
}) => ReadableStream<Chunk>;
