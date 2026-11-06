import type { IncomingMessage, ServerResponse } from "node:http";
import { runHostedRoute } from "../apps/web/server/hosted-route-response.js";
import { handleRealtimeTranscriptionSessionRequest } from "../apps/web/server/realtime-transcription-session-handler.js";

export default (request: IncomingMessage, response: ServerResponse) =>
	runHostedRoute(
		"realtimeTranscriptionSession",
		handleRealtimeTranscriptionSessionRequest,
		request,
		response,
	);
