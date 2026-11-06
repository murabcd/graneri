import {
	type HostedRouteId,
	matchHostedRoutePath,
} from "@workspace/ai/hosted-route-catalog";
import type { Connect, Plugin } from "vite";
import { handleApplyTemplateRequest } from "./apply-template-handler.js";
import {
	handleChatReconnectRequest,
	handleChatRequest,
	handleChatSteerRequest,
	handleChatStopRequest,
} from "./chat-handler.js";
import { handleClassifyMeetingEndRequest } from "./classify-meeting-end-handler.js";
import { handleEnhanceNoteRequest } from "./enhance-note-handler.js";
import { handleGenerateProjectDescriptionRequest } from "./generate-project-description-handler.js";
import {
	type HostedRouteHandler,
	runHostedRoute,
} from "./hosted-route-response.js";
import { handleRealtimeTranscriptionSessionRequest } from "./realtime-transcription-session-handler.js";

const hostedRouteHandlers = {
	applyTemplate: handleApplyTemplateRequest,
	chat: handleChatRequest,
	chatSteer: handleChatSteerRequest,
	chatStop: handleChatStopRequest,
	chatStream: handleChatReconnectRequest,
	classifyMeetingEnd: handleClassifyMeetingEndRequest,
	enhanceNote: handleEnhanceNoteRequest,
	generateProjectDescription: handleGenerateProjectDescriptionRequest,
	realtimeTranscriptionSession: handleRealtimeTranscriptionSessionRequest,
} satisfies Record<HostedRouteId, HostedRouteHandler>;

const getRequestPathname = (url: string | undefined) =>
	url?.split("?")[0] ?? "";

const createHostedApiMiddleware = (): Connect.NextHandleFunction => {
	return (request, response, next) => {
		const route = matchHostedRoutePath(getRequestPathname(request.url));
		if (!route) {
			next();
			return;
		}
		void runHostedRoute(
			route.id,
			hostedRouteHandlers[route.id],
			request,
			response,
		);
	};
};

export const graneriHostedApiPlugin = (): Plugin => {
	const middleware = createHostedApiMiddleware();

	return {
		name: "graneri-hosted-api",
		configureServer(server) {
			server.middlewares.use(middleware);
		},
		configurePreviewServer(server) {
			server.middlewares.use(middleware);
		},
	};
};
