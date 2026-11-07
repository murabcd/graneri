import type { IncomingMessage, ServerResponse } from "node:http";
import { getHostedChatConvexRouteError } from "@workspace/ai/hosted-chat-runtime";
import {
	getHostedRouteDefinition,
	type HostedRouteId,
} from "@workspace/ai/hosted-route-catalog";
import { type JsonObject, readJsonBody, sendJson } from "./http-utils.js";
import {
	createServerWideEvent,
	emitServerWideEvent,
	recordServerError,
	type ServerWideEvent,
} from "./server-logger.js";

// Node's fetch reports any failed upstream connection as this TypeError; the
// real reason (DNS, reset, timeout) is on its `cause`.
const isUpstreamFetchFailure = (error: unknown) =>
	error instanceof TypeError && error.message === "fetch failed";

type HostedRouteFailureReply = {
	errorCode: string;
	// Typed Convex lifecycle failures are expected outcomes, not server faults.
	expected: boolean;
	payload: JsonObject;
	statusCode: number;
};

// Maps a failure to its reply. Internal error messages never reach the user.
const getHostedRouteFailureReply = (
	error: unknown,
	response: ServerResponse,
): HostedRouteFailureReply => {
	const convexRouteError = getHostedChatConvexRouteError(error);
	if (convexRouteError && !response.headersSent) {
		return {
			errorCode: convexRouteError.eventErrorCode,
			expected: true,
			payload: convexRouteError.payload,
			statusCode: convexRouteError.statusCode,
		};
	}
	const isUpstreamFailure = isUpstreamFetchFailure(error);
	const errorCode = isUpstreamFailure
		? "upstream_unreachable"
		: "internal_error";
	return {
		errorCode,
		expected: false,
		payload: { error: "Something went wrong. Please try again.", errorCode },
		statusCode: isUpstreamFailure ? 502 : 500,
	};
};

// A failure after the response started streaming can only end it: its status
// is already sent.
const sendHostedRouteReply = (
	response: ServerResponse,
	statusCode: number,
	payload: JsonObject,
) => {
	if (response.headersSent) {
		if (!response.writableEnded) {
			response.end();
		}
		return;
	}
	sendJson(response, statusCode, payload);
};

// Unexpected failures are logged with their cause and answered with readable
// text. Typed Convex lifecycle failures are expected and answered directly.
export const sendHostedRouteError = ({
	error,
	request,
	response,
	startedAt,
}: {
	error: unknown;
	request: IncomingMessage;
	response: ServerResponse;
	// When the route began handling the request.
	startedAt: number;
}) => {
	const reply = getHostedRouteFailureReply(error, response);
	if (reply.expected) {
		sendHostedRouteReply(response, reply.statusCode, reply.payload);
		return;
	}

	const event = createServerWideEvent({
		event: "hosted_route.unhandled_error",
		request,
	});
	event.outcome = "error";
	event.status_code = reply.statusCode;
	event.error_code = reply.errorCode;
	recordServerError({ error, event, operation: "hosted_route" });
	emitServerWideEvent({ event, level: "error", startedAt });
	sendHostedRouteReply(response, reply.statusCode, reply.payload);
};

/**
 * Settles a failure inside a route that owns its wide event: the error is
 * recorded and emitted once on that event, then answered with `clientError`
 * or the same reply as an unhandled error. The route returns afterwards, so
 * the router never logs the failure a second time.
 */
export const failHostedRouteRequest = ({
	clientError,
	emit,
	error,
	errorCode,
	event,
	operation,
	response,
}: {
	clientError?: { message: string; statusCode: number };
	emit: () => void;
	error: unknown;
	errorCode: string;
	event: ServerWideEvent;
	operation: string;
	response: ServerResponse;
}) => {
	const reply = clientError
		? {
				payload: { error: clientError.message },
				statusCode: clientError.statusCode,
			}
		: getHostedRouteFailureReply(error, response);
	recordServerError({ error, event, operation });
	event.outcome = "error";
	event.status_code = reply.statusCode;
	event.error_code = errorCode;
	emit();
	sendHostedRouteReply(response, reply.statusCode, reply.payload);
};

/** Reads a JSON body; a malformed body is a client error, not a server fault. */
export const readHostedRouteJsonBody = async <TBody>({
	emit,
	event,
	request,
	response,
}: {
	emit: () => void;
	event: ServerWideEvent;
	request: IncomingMessage;
	response: ServerResponse;
}): Promise<{ ok: true; body: TBody } | { ok: false }> => {
	try {
		return { ok: true, body: await readJsonBody<TBody>(request) };
	} catch (error) {
		failHostedRouteRequest({
			clientError: {
				message: "The request body must be valid JSON.",
				statusCode: 400,
			},
			emit,
			error,
			errorCode: "request_parse_failed",
			event,
			operation: "request_parse",
			response,
		});
		return { ok: false };
	}
};

export type HostedRouteHandler = (
	request: IncomingMessage,
	response: ServerResponse,
) => Promise<void>;

// The one entry for every hosted route, shared by the Vite dev server and the
// deployed functions: method check, handler, and the unhandled-error reply.
// Each deployed function passes only its own handler, so it bundles only that
// route.
export const runHostedRoute = async (
	routeId: HostedRouteId,
	handler: HostedRouteHandler,
	request: IncomingMessage,
	response: ServerResponse,
) => {
	if (request.method !== getHostedRouteDefinition(routeId).method) {
		sendJson(response, 405, { error: "Method not allowed." });
		return;
	}

	const startedAt = Date.now();
	try {
		await handler(request, response);
	} catch (error) {
		sendHostedRouteError({ error, request, response, startedAt });
	}
};
