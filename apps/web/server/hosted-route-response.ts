import type { IncomingMessage, ServerResponse } from "node:http";
import { getHostedChatConvexRouteError } from "@workspace/ai/hosted-chat-runtime";
import {
	createServerWideEvent,
	emitServerWideEvent,
	recordServerError,
} from "./server-logger.js";

// The part of a Node response these helpers write to.
type HostedRouteResponse = {
	statusCode: number;
	setHeader(name: string, value: string): unknown;
	end(body: string): unknown;
};

const sendJson = (
	response: HostedRouteResponse,
	statusCode: number,
	payload: Record<string, string>,
) => {
	response.statusCode = statusCode;
	response.setHeader("Content-Type", "application/json");
	response.end(JSON.stringify(payload));
};

export const sendHostedRouteMethodNotAllowed = (response: ServerResponse) => {
	sendJson(response, 405, { error: "Method not allowed." });
};

// Node's fetch reports any failed upstream connection as this TypeError; the
// real reason (DNS, reset, timeout) is on its `cause`.
const isUpstreamFetchFailure = (error: unknown) =>
	error instanceof TypeError && error.message === "fetch failed";

// Unexpected failures are logged with their cause and answered with readable
// text; internal error messages never reach the user.
export const sendHostedRouteError = ({
	error,
	request,
	response,
	startedAt,
}: {
	error: unknown;
	request: IncomingMessage;
	response: HostedRouteResponse;
	// When the route began handling the request.
	startedAt: number;
}) => {
	const routeError = getHostedChatConvexRouteError(error);
	if (routeError) {
		sendJson(response, routeError.statusCode, {
			error: routeError.error,
			errorCode: routeError.errorCode,
		});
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

	sendJson(response, statusCode, {
		error: "Something went wrong. Please try again.",
		errorCode,
	});
};
