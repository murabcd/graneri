import type { IncomingMessage, ServerResponse } from "node:http";
import { handleClassifyMeetingEndRequest } from "../apps/web/server/classify-meeting-end-handler.js";
import { runHostedRoute } from "../apps/web/server/hosted-route-response.js";

export default (request: IncomingMessage, response: ServerResponse) =>
	runHostedRoute(
		"classifyMeetingEnd",
		handleClassifyMeetingEndRequest,
		request,
		response,
	);
