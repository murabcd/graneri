import type { IncomingMessage, ServerResponse } from "node:http";
import { getHostedChatConvexRouteError } from "@workspace/ai/hosted-chat-runtime";
import {
	getHostedRouteDefinition,
	type HostedRouteId,
} from "@workspace/ai/hosted-route-catalog";
import { sendJson } from "./http-utils.js";
import {
	createServerWideEvent,
	emitServerWideEvent,
	recordServerError,
} from "./server-logger.js";

// Node's fetch reports any failed upstream connection as this TypeError; the
// real reason (DNS, reset, timeout) is on its `cause`.
const isUpstreamFetchFailure = (error: unknown) =>
	error instanceof TypeError && error.message === "fetch failed";

// Unexpected failures are logged with their cause and answered with readable
// text; internal error messages never reach the user. A failure after the
// response started streaming can only end it: its status is already sent.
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
	const convexRouteError = getHostedChatConvexRouteError(error);
	if (convexRouteError && !response.headersSent) {
		sendJson(response, convexRouteError.statusCode, convexRouteError.payload);
		return;
	}

	const isUpstreamFailure = isUpstreamFetchFailure(error);
	const statusCode = isUpstreamFailure ? 502 : 500;
	const errorCode = isUpstreamFailure
		? "upstream_unreachable"
		: "internal_error";
	const event = createServerWideEvent({
		event: "hosted_route.unhandled_error",
		request,
	});
	event.outcome = "error";
	event.status_code = statusCode;
	event.error_code = errorCode;
	recordServerError({ error, event, operation: "hosted_route" });
	emitServerWideEvent({ event, level: "error", startedAt });

	if (response.headersSent) {
		response.end();
		return;
	}
	sendJson(response, statusCode, {
		error: "Something went wrong. Please try again.",
		errorCode,
	});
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
