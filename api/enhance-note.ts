import type { IncomingMessage, ServerResponse } from "node:http";
import { handleEnhanceNoteRequest } from "../apps/web/server/enhance-note-handler.js";
import { runHostedRoute } from "../apps/web/server/hosted-route-response.js";

export default (request: IncomingMessage, response: ServerResponse) =>
	runHostedRoute("enhanceNote", handleEnhanceNoteRequest, request, response);
