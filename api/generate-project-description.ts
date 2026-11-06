import type { IncomingMessage, ServerResponse } from "node:http";
import { handleGenerateProjectDescriptionRequest } from "../apps/web/server/generate-project-description-handler.js";
import { runHostedRoute } from "../apps/web/server/hosted-route-response.js";

export default (request: IncomingMessage, response: ServerResponse) =>
	runHostedRoute(
		"generateProjectDescription",
		handleGenerateProjectDescriptionRequest,
		request,
		response,
	);
