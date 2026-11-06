import { getSelectedNoteSourceIds } from "@workspace/ai/capability-metadata";
import type { ChatSettings } from "@workspace/ai/chat-settings";
import {
	buildHostedNotesContext,
	getHostedChatConvexRouteError,
	getHostedChatInputValidationErrorResponse,
	getStoredHostedNoteContext,
	type HostedChatTurnIntent,
	validateHostedChatInput,
} from "@workspace/ai/hosted-chat-runtime";
import {
	createHostedChatTurnInput,
	type HostedActiveStreamSession,
} from "@workspace/ai/hosted-chat-turn";
import { getHostedUserQuestionAnswer } from "@workspace/ai/hosted-user-question";
import { isLocalFolderToolContinuationMessage } from "@workspace/ai/local-folder-tool-contract";
import {
	getToolApprovalResponse,
	getToolApprovalResponses,
} from "@workspace/ai/tool-approval-state";
import { loadWorkspaceToolConnections } from "@workspace/ai/workspace-tool-catalog";
import type { ConvexHttpClient } from "convex/browser";
import { api } from "../../../convex/_generated/api.js";
import type { Id } from "../../../convex/_generated/dataModel.js";
import { isRunNoLongerSteerable } from "./chat-accepted-turn-transaction.js";
import { createCanonicalChatAssistantContinuation } from "./chat-assistant-continuation.js";
import {
	prepareServerAssistantRunInput,
	type ServerAssistantRunCompletionInput,
	type ServerAssistantRunContext,
} from "./chat-assistant-run-input.js";
import { createHostedChatAutomationActions } from "./chat-automation-actions.js";
import type {
	AttachableAssistantRun,
	ChatRequestBody,
} from "./chat-handler-types.js";
import { createHostedChatTurnRouteErrorResponder } from "./chat-turn-route-errors.js";
import {
	type HostedChatTurnRouteEnvironment,
	runHostedChatTurnStreamRuntime,
} from "./chat-turn-stream-runtime.js";

type HostedChatTurnRequest = Pick<
	ChatRequestBody,
	| "appsEnabled"
	| "localCapabilitySession"
	| "mentions"
	| "message"
	| "messageId"
	| "noteContext"
	| "recipeSlug"
	| "selectedSourceIds"
	| "supersedeActiveRun"
	| "trigger"
> & {
	chatId: string;
	projectId: Id<"projects"> | null;
	turnIntent: HostedChatTurnIntent<
		Id<"assistantRuns">,
		Id<"assistantQueuedMessages">
	>;
	workspaceId: Id<"workspaces">;
};

type HostedChatTurnModel = Pick<
	ServerAssistantRunCompletionInput,
	"defaultTimezone" | "providerOptions"
> & {
	generateTitleOnFirstUserMessage: boolean;
	noteId: Id<"notes"> | null;
};

type HostedChatTurnAdmission = {
	admissionReservationId?: Id<"aiAdmissionReservations">;
	safetyIdentifier: string;
};

type ExecuteHostedChatTurnArgs = {
	admission: HostedChatTurnAdmission;
	attachableRun: AttachableAssistantRun | null;
	environment: HostedChatTurnRouteEnvironment;
	model: HostedChatTurnModel;
	request: HostedChatTurnRequest;
	settings: ChatSettings;
};

const loadNotesContext = async ({
	client,
	mentions,
	workspaceId,
}: {
	client: ConvexHttpClient;
	mentions?: string[];
	workspaceId: Id<"workspaces">;
}) => {
	const noteIds = getSelectedNoteSourceIds({ mentions }) as Id<"notes">[];
	const notes =
		noteIds.length > 0
			? await client.query(api.notes.getChatContext, {
					workspaceId,
					ids: noteIds,
				})
			: [];

	return buildHostedNotesContext(notes);
};

const loadAppConnections = async ({
	client,
	workspaceId,
}: {
	client: ConvexHttpClient;
	workspaceId: Id<"workspaces">;
}) =>
	await loadWorkspaceToolConnections([
		{
			label: "Google",
			load: async () =>
				await client.action(api.googleTools.listAvailableSources, {
					workspaceId,
				}),
		},
		{
			label: "Connected app",
			load: async () =>
				await client.query(api.appConnections.listSources, { workspaceId }),
		},
	]);

const loadSelectedRecipe = async ({
	client,
	recipeSlug,
	workspaceId,
}: {
	client: ConvexHttpClient;
	recipeSlug?: string | null;
	workspaceId: Id<"workspaces">;
}) => {
	if (!recipeSlug) {
		return null;
	}
	const recipes = await client.query(api.recipes.list, { workspaceId });
	const selectedRecipe = recipes.find((recipe) => recipe.slug === recipeSlug);
	if (!selectedRecipe) {
		throw new Error("The selected recipe is no longer available.");
	}
	return selectedRecipe;
};

const loadStoredNoteContext = async ({
	client,
	noteId,
	workspaceId,
}: {
	client: ConvexHttpClient;
	noteId: Id<"notes">;
	workspaceId: Id<"workspaces">;
}) => {
	const notes = await client.query(api.notes.getChatContext, {
		workspaceId,
		ids: [noteId],
	});
	return getStoredHostedNoteContext(notes[0]);
};

export const executeHostedChatTurn = async ({
	admission,
	attachableRun,
	environment,
	model,
	request,
	settings,
}: ExecuteHostedChatTurnArgs) => {
	const { client, emitEvent, logLatency, response, sendJson, wideEvent } =
		environment;
	const {
		appsEnabled = true,
		chatId,
		localCapabilitySession = null,
		mentions,
		message,
		messageId,
		noteContext,
		projectId,
		recipeSlug,
		selectedSourceIds,
		supersedeActiveRun,
		trigger,
		turnIntent,
		workspaceId,
	} = request;
	const continueRunId =
		turnIntent.type === "steer"
			? turnIntent.runId
			: turnIntent.type === "direct"
				? turnIntent.continueRunId
				: null;
	const { chatMode, webSearchEnabled } = settings;
	const pendingUserQuestion =
		attachableRun?.pendingDecision?.type === "user_question"
			? attachableRun.pendingDecision
			: null;
	const { queuedInput, turnController } = createHostedChatTurnInput<
		Id<"workspaces">,
		string,
		Id<"assistantRuns">,
		Id<"assistantQueuedMessages">
	>({
		workspaceId,
		chatId,
		claimForReplay: (args) =>
			client.mutation(api.assistantQueuedMessages.claimForReplay, args),
		claimForSteer: (args) =>
			client.mutation(api.assistantQueuedMessages.claimForSteer, args),
		releaseClaimed: (args) =>
			client.mutation(api.assistantQueuedMessages.releaseClaimed, args),
		attachableRun,
		validateInput: (inputMessage) => {
			if (
				getToolApprovalResponse(inputMessage) ||
				(pendingUserQuestion &&
					getHostedUserQuestionAnswer({
						message: inputMessage,
						decision: pendingUserQuestion,
					}) !== null) ||
				(localCapabilitySession &&
					isLocalFolderToolContinuationMessage(inputMessage))
			) {
				return { ok: true };
			}
			try {
				validateHostedChatInput(inputMessage);
				return { ok: true };
			} catch (error) {
				return {
					ok: false,
					...getHostedChatInputValidationErrorResponse(error).payload,
				};
			}
		},
	});
	const turnRouteErrors = createHostedChatTurnRouteErrorResponder({
		continueRunId,
		emitWideEvent: emitEvent,
		response,
		sendJson,
		turnController,
		wideEvent,
	});
	let preparedTurnInput: Awaited<
		ReturnType<typeof turnController.prepareInput>
	>;
	try {
		preparedTurnInput = await turnController.prepareInput({
			message,
			turnIntent,
		});
	} catch (error) {
		if (turnIntent.type === "steer" && isRunNoLongerSteerable(error)) {
			// A failed claim is atomic: no lease was acquired or input accepted.
			turnRouteErrors.sendAcceptanceFailure({
				failure: { type: "steer_run_ended" },
			});
		} else if (!turnRouteErrors.sendConvexError(error)) {
			throw error;
		}
		return;
	}
	if (!preparedTurnInput.ok) {
		if (
			turnIntent.type === "steer" &&
			preparedTurnInput.phase === "active_run_mismatch"
		) {
			turnRouteErrors.sendAcceptanceFailure({
				failure: { type: "steer_run_ended" },
			});
		} else {
			turnRouteErrors.sendTurnControllerError(preparedTurnInput);
		}
		return;
	}
	const { effectiveMessage } = preparedTurnInput;
	const isLocalFolderToolContinuation =
		Boolean(localCapabilitySession) &&
		isLocalFolderToolContinuationMessage(effectiveMessage);
	const userQuestionAnswer = pendingUserQuestion
		? getHostedUserQuestionAnswer({
				message: effectiveMessage,
				decision: pendingUserQuestion,
			})
		: null;
	if (pendingUserQuestion && continueRunId && userQuestionAnswer === null) {
		turnRouteErrors.send({
			eventErrorCode: "user_question_answer_invalid",
			payload: {
				error: "Questionnaire continuation is missing its tool answer.",
				errorCode: "user_question_answer_invalid",
			},
			statusCode: 400,
		});
		return;
	}
	let activeStreamSession: HostedActiveStreamSession<
		Id<"assistantRuns">,
		Id<"assistantQueuedMessages">
	> | null = null;
	let assistantRun: ServerAssistantRunContext;
	let toolApprovalResponse: ReturnType<typeof getToolApprovalResponse>;
	try {
		toolApprovalResponse = getToolApprovalResponse(effectiveMessage);
		const preparedAssistantRunInput = await prepareServerAssistantRunInput({
			anchorMessageId: effectiveMessage.id,
			attachableRunId: attachableRun?._id,
			chatId,
			continueRunId,
			convexClient: client,
			logLatency,
			message: effectiveMessage,
			messageId:
				toolApprovalResponse ||
				userQuestionAnswer !== null ||
				isLocalFolderToolContinuation
					? undefined
					: messageId,
			onBranchError: async ({ error, messageId: branchMessageId }) => {
				if (
					turnIntent.type !== "steer" &&
					queuedInput.hasClaimed &&
					!(await turnRouteErrors.releaseClaimedQueuedMessage(
						"steer_queue_branch_create_release",
					))
				) {
					return true;
				}
				const routeError = getHostedChatConvexRouteError(error);
				turnRouteErrors.send({
					eventErrorCode: routeError?.errorCode ?? "branch_create_failed",
					log: {
						cause: error,
						details: { message_id: branchMessageId },
						operation: "branch_create",
					},
					payload: {
						error: routeError?.error ?? "Failed to prepare edited chat branch.",
						...(routeError && { errorCode: routeError.errorCode }),
					},
					statusCode: routeError?.statusCode ?? 500,
				});
				return true;
			},
			pendingMessages: [],
			prepareMessage:
				toolApprovalResponse ||
				userQuestionAnswer !== null ||
				isLocalFolderToolContinuation
					? ({ storedMessages }) =>
							createCanonicalChatAssistantContinuation({
								approval: toolApprovalResponse
									? {
											response: toolApprovalResponse,
											responses: getToolApprovalResponses(effectiveMessage),
										}
									: null,
								localFolderToolContinuation: isLocalFolderToolContinuation
									? effectiveMessage
									: null,
								storedMessage: storedMessages.find(
									(storedMessage) => storedMessage.id === effectiveMessage.id,
								),
								userQuestion:
									userQuestionAnswer !== null && pendingUserQuestion
										? {
												answer: userQuestionAnswer,
												decision: pendingUserQuestion,
											}
										: null,
							})
					: undefined,
			safetyIdentifier: admission.safetyIdentifier,
			trigger,
			workspaceId,
		});
		if (!preparedAssistantRunInput.ok) {
			return;
		}
		assistantRun = await preparedAssistantRunInput.complete({
			appsEnabled,
			artifactAuthoringApi: api.artifactAuthoring,
			chatMode,
			automationActions: createHostedChatAutomationActions({
				chatId,
				convexClient: client,
				workspaceId,
			}),
			chatAttachmentsApi: api.chatAttachments,
			chatId,
			convexClient: client,
			defaultModel: settings.model,
			defaultReasoningEffort: settings.reasoningEffort,
			defaultServiceTier: settings.serviceTier,
			defaultTimezone: model.defaultTimezone,
			getActiveStreamSession: () => activeStreamSession,
			getProjectContext: () =>
				client.query(api.projects.getChatContext, { workspaceId, projectId }),
			getNotesContext: () =>
				loadNotesContext({ client, mentions, workspaceId }),
			getAppConnections: () => loadAppConnections({ client, workspaceId }),
			getSelectedRecipe: ({ recipeSlug: selectedRecipeSlug }) =>
				loadSelectedRecipe({
					client,
					recipeSlug: selectedRecipeSlug,
					workspaceId,
				}),
			getStoredNoteContext: () => {
				if (!model.noteId) {
					throw new Error("Stored note context requires a resolved note id.");
				}
				return loadStoredNoteContext({
					client,
					noteId: model.noteId,
					workspaceId,
				});
			},
			getUserProfileContext: () =>
				client.query(api.userPreferences.getAiProfileContext, {}),
			localCapabilitySession,
			logLatency,
			noteContext,
			noteId: model.noteId,
			providerOptions: model.providerOptions,
			publishRunPlan: async (plan) => {
				const runId = activeStreamSession?.persister.runId;
				if (!runId) {
					throw new Error("Run activity requires an active assistant run.");
				}
				await client.mutation(api.assistantRunActivity.publishPlan, {
					runId,
					plan,
				});
			},
			recipeSlug,
			selectedSourceIds,
			webSearchEnabled,
			workspaceId,
		});
		logLatency("chat.messages_validated", {
			chatMessageCount: assistantRun.chatMessages.length,
		});
	} catch (error) {
		if (queuedInput.hasClaimed) {
			if (
				!(await turnRouteErrors.releaseClaimedQueuedMessage(
					"steer_run_prepare_release",
				))
			) {
				return;
			}
			turnRouteErrors.send({
				eventErrorCode: "steer_preparation_failed",
				log: { cause: error, operation: "steer_run_prepare" },
				payload: { error: "Failed to prepare steered assistant run." },
				statusCode: 500,
			});
			return;
		}
		if (turnRouteErrors.sendConvexError(error)) {
			return;
		}
		throw error;
	}

	const localFolderContinuationMessage = isLocalFolderToolContinuation
		? assistantRun.inputMessage
		: undefined;
	if (isLocalFolderToolContinuation && !localFolderContinuationMessage) {
		throw new Error("Local folder tool continuation was not prepared.");
	}

	const lastUserMessage =
		effectiveMessage.role === "user" ? effectiveMessage : undefined;
	const result = await runHostedChatTurnStreamRuntime({
		acceptedInput: {
			attachableRun,
			queuedInput,
			toolApprovalResponse,
			turnIntent,
			turnController,
			userQuestionAnswer,
		},
		environment,
		policy: {
			admissionReservationId: admission.admissionReservationId,
			appsEnabled,
			chatId,
			localCapabilitySession,
			defaultTimezone: model.defaultTimezone,
			noteId: model.noteId,
			projectId,
			safetyIdentifier: admission.safetyIdentifier,
			selectedSourceIds: appsEnabled ? (selectedSourceIds ?? []) : [],
			settings,
			supersedeActiveRun,
			trigger,
			workspaceId,
		},
		preparedRun: {
			agent: assistantRun.agent,
			appConnections: assistantRun.appConnections,
			assistantContinuationMessageId: isLocalFolderToolContinuation
				? effectiveMessage.id
				: undefined,
			chatMessages: assistantRun.chatMessages,
			finalizedToolSet: assistantRun.finalizedToolSet,
			instructions: assistantRun.instructions,
			lastUserMessage,
			localFolderContinuationMessage:
				localFolderContinuationMessage ?? undefined,
			localFolderRoots: assistantRun.localFolderRoots,
			shouldGenerateChatTitle: Boolean(
				lastUserMessage && model.generateTitleOnFirstUserMessage,
			),
		},
	});
	activeStreamSession = result.activeStreamSession;
};
