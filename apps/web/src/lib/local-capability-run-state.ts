import type { AttachableAssistantRun } from "./attachable-assistant-run";

// A run whose model step waits on desktop-local tool calls that a desktop
// renderer owns through the run's local capability session. Its stream is not
// resumed and its producer is not presumed orphaned: renderer recovery
// resolves those calls and continues the run. Shared by the reconnect route
// and the renderer so both agree on who owns such a run.
export const awaitsDesktopLocalTools = (
	run: Pick<
		AttachableAssistantRun,
		"localCapabilitySession" | "pendingLocalCapabilityToolCalls"
	>,
) =>
	Boolean(run.localCapabilitySession) &&
	(run.pendingLocalCapabilityToolCalls?.length ?? 0) > 0;

// Whether the run still accepts this desktop-local call's output: it is live
// (running, or parked on a decision in the same step) and that exact call is
// still pending. The live handler, the automatic continuation, and recovery
// all deliver an output only under this one condition.
export const awaitsLocalToolCall = (
	run: Pick<
		AttachableAssistantRun,
		"pendingLocalCapabilityToolCalls" | "status"
	>,
	toolCall: { toolCallId: string; toolName: string },
) =>
	(run.status === "running" || run.status === "waiting_for_user") &&
	(run.pendingLocalCapabilityToolCalls ?? []).some(
		(pending) =>
			pending.toolCallId === toolCall.toolCallId &&
			pending.toolName === toolCall.toolName,
	);
