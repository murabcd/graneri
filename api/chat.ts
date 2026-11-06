import type { IncomingMessage, ServerResponse } from "node:http";
import { handleChatRequest } from "../apps/web/server/chat-handler.js";
import { runHostedRoute } from "../apps/web/server/hosted-route-response.js";

export default (request: IncomingMessage, response: ServerResponse) =>
	runHostedRoute("chat", handleChatRequest, request, response);
