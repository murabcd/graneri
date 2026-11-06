import { createHostedActiveChatStreamSession } from "./hosted-chat-active-stream.mjs";

export const getHostedChatRunStartPolicy = ({ trigger }) =>
	trigger === "regenerate-message" ? "supersede" : "reject";

const getErrorText = (error, fallback) =>
	error instanceof Error ? error.message : fallback;

export const startHostedChatRun = async ({
	assistantMessageId,
	attachableRun,
	chatId,
	continueRunId,
	controllers,
	failAssistantRun,
	finishActiveStreamToolCall,
	localCapabilitySession,
	model,
	reasoningEffort,
	serviceTier,
	startActiveStream,
	startActiveStreamToolCall,
	startAssistantRun,
	trigger,
	transitionActiveStreamGeneration,
	updateActiveStream,
	workspaceId,
}) => {
	let assistantRun =
		continueRunId && attachableRun?._id === continueRunId
			? attachableRun
			: null;
	let activeStreamSession = null;

	try {
		assistantRun ??= await startAssistantRun({
			workspaceId,
			chatId,
			assistantMessageId,
			localCapabilitySession,
			model,
			reasoningEffort,
			serviceTier,
			policy: getHostedChatRunStartPolicy({ trigger }),
		});

		activeStreamSession = createHostedActiveChatStreamSession({
			controllers,
			workspaceId,
			chatId,
			messageId: assistantMessageId,
			runId: assistantRun._id,
			callbacks: {
				startActiveStream: (args) =>
					startActiveStream({
						...args,
						assistantMessageId,
					}),
				updateActiveStream,
				startActiveStreamToolCall,
				finishActiveStreamToolCall,
				transitionActiveStreamGeneration,
			},
		});
		await activeStreamSession.start();

		return {
			activeStreamSession,
			assistantRun,
			ok: true,
		};
	} catch (error) {
		let terminalizationError = null;
		if (assistantRun) {
			await failAssistantRun({
				runId: assistantRun._id,
				assistantMessageId,
				errorText: getErrorText(error, "Unknown stream start error"),
			}).catch((failError) => {
				terminalizationError = failError;
			});
		}
		activeStreamSession?.cleanup();

		return {
			activeStreamSession,
			assistantRun,
			error,
			ok: false,
			terminalizationError,
		};
	}
};
