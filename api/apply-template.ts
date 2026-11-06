import type { IncomingMessage, ServerResponse } from "node:http";
import { handleApplyTemplateRequest } from "../apps/web/server/apply-template-handler.js";
import { runHostedRoute } from "../apps/web/server/hosted-route-response.js";

export default (request: IncomingMessage, response: ServerResponse) =>
	runHostedRoute(
		"applyTemplate",
		handleApplyTemplateRequest,
		request,
		response,
	);
