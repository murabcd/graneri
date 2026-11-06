import {
	hostedChatAssistantRunIdHeader,
	hostedChatReplayAcceptedHeader,
	hostedChatReplayQueuedMessageIdHeader,
	hostedChatSteerAcceptedHeader,
	hostedChatSteerQueuedMessageIdHeader,
	hostedChatSteerTurnIdHeader,
} from "@workspace/ai/hosted-chat-response-headers";
import { DefaultChatTransport, type UIMessage } from "ai";
import * as React from "react";
import type { QueuedReplayOrigin } from "@/lib/chat-request-preparation";
import { connectChatStream } from "@/lib/chat-resume";
import { FrameBudgetedChatTransport } from "@/lib/frame-budgeted-chat-transport";
import { readHostedApiError } from "@/lib/hosted-api-error";
import type { QueuedChatAcceptance } from "@/lib/queued-chat-session";
import {
	ResumableChatTransport,
	type ResumableChatTransportOptions,
} from "@/lib/resumable-chat-transport";
import { getChatApiUrl, getHostedApiUrl } from "@/lib/runtime-config";
import type { Id } from "../../../../convex/_generated/dataModel";

// Records the run a request's acceptance names, keyed by that request's signal.
export type OnRunAccepted = (
	signal: AbortSignal,
	runId: Id<"assistantRuns">,
) => void;

type ChatTransportRoutingBody = {
	replayQueuedMessageId?: string;
	replayQueuedMessageOrigin?: QueuedReplayOrigin;
	replayQueuedMessageStatus?: "paused" | "queued";
	steerQueuedMessageId?: string;
};

type QueuedReplayRequestBody = {
	origin: QueuedReplayOrigin;
	replayQueuedMessageId: string;
	replayQueuedMessageStatus: "paused" | "queued";
	serverRequestBody: string;
};

export const getWorkspaceChatSendApi = ({
	body,
	chatApiUrl,
	chatSteerApiUrl,
}: {
	body: ChatTransportRoutingBody | undefined;
	chatApiUrl: string;
	chatSteerApiUrl: string;
}) =>
	typeof body?.steerQueuedMessageId === "string" ? chatSteerApiUrl : chatApiUrl;

const isServerOwnedQueuedSend = (body: ChatTransportRoutingBody | undefined) =>
	typeof body?.replayQueuedMessageId === "string" ||
	typeof body?.steerQueuedMessageId === "string";

const parseQueuedReplayRequestBody = (
	body: BodyInit | null | undefined,
): QueuedReplayRequestBody | null => {
	if (typeof body !== "string") {
		return null;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return null;
	}
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("replayQueuedMessageId" in parsed) ||
		!("replayQueuedMessageOrigin" in parsed) ||
		!("replayQueuedMessageStatus" in parsed) ||
		typeof parsed.replayQueuedMessageId !== "string" ||
		(parsed.replayQueuedMessageOrigin !== "automatic" &&
			parsed.replayQueuedMessageOrigin !== "manual") ||
		(parsed.replayQueuedMessageStatus !== "paused" &&
			parsed.replayQueuedMessageStatus !== "queued")
	) {
		return null;
	}
	const { replayQueuedMessageOrigin, ...serverRequestBody } = parsed;

	return {
		origin: replayQueuedMessageOrigin,
		replayQueuedMessageId: parsed.replayQueuedMessageId,
		replayQueuedMessageStatus: parsed.replayQueuedMessageStatus,
		serverRequestBody: JSON.stringify(serverRequestBody),
	};
};

const isStaleAutomaticQueuedReplay = async ({
	queuedReplay,
	response,
}: {
	queuedReplay: QueuedReplayRequestBody | null;
	response: Response;
}) => {
	if (response.ok) {
		return false;
	}
	if (
		queuedReplay?.origin !== "automatic" ||
		queuedReplay.replayQueuedMessageStatus !== "queued"
	) {
		return false;
	}

	const { errorCode } = readHostedApiError(await response.clone().text(), "");
	return errorCode === "QUEUED_MESSAGE_NOT_FOUND";
};

export const createWorkspaceChatFetch =
	(
		baseFetch: typeof fetch = globalThis.fetch,
		onQueuedAcceptance?: (acceptance: QueuedChatAcceptance) => void,
		onRunAccepted?: OnRunAccepted,
	): typeof fetch =>
	async (input, init) => {
		const queuedReplay = parseQueuedReplayRequestBody(init?.body);
		const response = await baseFetch(
			input,
			queuedReplay ? { ...init, body: queuedReplay.serverRequestBody } : init,
		);
		const acceptedRunId = response.headers.get(hostedChatAssistantRunIdHeader);
		if (acceptedRunId && init?.signal) {
			onRunAccepted?.(init.signal, acceptedRunId as Id<"assistantRuns">);
		}
		if (
			await isStaleAutomaticQueuedReplay({
				queuedReplay,
				response,
			})
		) {
			return new Response("", {
				status: 200,
				statusText: "OK",
				headers: { "Content-Type": "text/event-stream" },
			});
		}
		const steerAccepted =
			response.headers.get(hostedChatSteerAcceptedHeader) === "true";
		const replayAccepted =
			response.headers.get(hostedChatReplayAcceptedHeader) === "true";
		const acceptedSteerQueuedMessageId = steerAccepted
			? response.headers.get(hostedChatSteerQueuedMessageIdHeader)
			: null;
		const acceptedReplayQueuedMessageId = replayAccepted
			? response.headers.get(hostedChatReplayQueuedMessageIdHeader)
			: null;
		if (acceptedSteerQueuedMessageId) {
			onQueuedAcceptance?.({
				queuedMessageId: acceptedSteerQueuedMessageId,
				type: "steer",
			});
		}
		if (acceptedReplayQueuedMessageId) {
			onQueuedAcceptance?.({
				queuedMessageId: acceptedReplayQueuedMessageId,
				type: "replay",
			});
		}
		if (response.ok || (!steerAccepted && !replayAccepted)) {
			return response;
		}

		const headers = new Headers({
			"Content-Type": "text/event-stream",
		});
		if (steerAccepted) {
			headers.set(hostedChatSteerAcceptedHeader, "true");
			const acceptedTurnId = response.headers.get(hostedChatSteerTurnIdHeader);
			if (acceptedTurnId) {
				headers.set(hostedChatSteerTurnIdHeader, acceptedTurnId);
			}
			if (acceptedSteerQueuedMessageId) {
				headers.set(
					hostedChatSteerQueuedMessageIdHeader,
					acceptedSteerQueuedMessageId,
				);
			}
		}

		if (replayAccepted) {
			headers.set(hostedChatReplayAcceptedHeader, "true");
			if (acceptedReplayQueuedMessageId) {
				headers.set(
					hostedChatReplayQueuedMessageIdHeader,
					acceptedReplayQueuedMessageId,
				);
			}
		}

		return new Response("", {
			status: 200,
			statusText: "OK",
			headers,
		});
	};

export const prepareWorkspaceChatSendBody = ({
	body,
	id,
	message,
	messageId,
	trigger,
	workspaceId,
}: {
	body: ChatTransportRoutingBody | undefined;
	id: string;
	message: unknown;
	messageId: string | undefined;
	trigger: unknown;
	workspaceId: string | null;
}) => {
	if (isServerOwnedQueuedSend(body)) {
		return {
			...body,
			id,
			workspaceId,
		};
	}

	return {
		...body,
		id,
		message,
		trigger,
		messageId,
		workspaceId,
	};
};

export const useWorkspaceChatTransport = (
	workspaceId: string | null,
	onQueuedAcceptance?: (acceptance: QueuedChatAcceptance) => void,
	onReconnectChange?: ResumableChatTransportOptions<UIMessage>["onReconnectChange"],
	onRunAccepted?: OnRunAccepted,
) =>
	React.useMemo(() => {
		const chatApiUrl = getChatApiUrl();
		const chatSteerApiUrl = getHostedApiUrl("chatSteer");

		const transport = new DefaultChatTransport({
			api: chatApiUrl,
			fetch: createWorkspaceChatFetch(
				globalThis.fetch,
				onQueuedAcceptance,
				onRunAccepted,
			),
			prepareSendMessagesRequest: ({
				id,
				messages,
				body,
				headers,
				credentials,
				trigger,
				messageId,
			}) => ({
				api: getWorkspaceChatSendApi({
					body,
					chatApiUrl,
					chatSteerApiUrl,
				}),
				headers,
				credentials,
				body: prepareWorkspaceChatSendBody({
					body,
					id,
					message: messages[messages.length - 1],
					trigger,
					messageId,
					workspaceId,
				}),
			}),
		});

		return new FrameBudgetedChatTransport(
			new ResumableChatTransport({
				transport,
				connect: (request) => connectChatStream({ ...request, workspaceId }),
				onReconnectChange,
			}),
		);
	}, [onQueuedAcceptance, onReconnectChange, onRunAccepted, workspaceId]);
