import { z } from "zod";
import {
	LOCAL_FOLDER_TOOL_NAMES,
	parseLocalFolderToolOutput,
} from "./local-folder-tool-definitions.mjs";
import {
	parseUiMessageMetadataJson,
	parseUiMessagePartsJson,
} from "./ui-message-codec.mjs";

export { LOCAL_FOLDER_TOOL_NAMES };

const localFolderToolNameSet = new Set(LOCAL_FOLDER_TOOL_NAMES);

export const isLocalFolderToolName = (toolName) =>
	localFolderToolNameSet.has(toolName);

const toolPartSchema = z.looseObject({
	errorText: z.string().optional(),
	output: z.unknown().optional(),
	state: z.string(),
	toolCallId: z.string().min(1),
	toolName: z.string().optional(),
	type: z.string(),
});

const getToolName = (part) => {
	if (part.type === "dynamic-tool") {
		return part.toolName ?? null;
	}

	return part.type.startsWith("tool-") ? part.type.slice("tool-".length) : null;
};

const getLocalFolderToolPart = (value) => {
	const result = toolPartSchema.safeParse(value);
	if (!result.success) {
		return null;
	}

	const toolName = getToolName(result.data);
	return toolName && isLocalFolderToolName(toolName)
		? { part: result.data, toolName }
		: null;
};

const getCompletedLocalFolderToolPart = (value) => {
	const localToolPart = getLocalFolderToolPart(value);
	if (!localToolPart) {
		return null;
	}

	const { part } = localToolPart;
	if (part.state === "output-available" && "output" in part) {
		const result = parseLocalFolderToolOutput(
			localToolPart.toolName,
			part.output,
		);
		return result.success
			? {
					part: { ...part, output: result.data },
					toolName: localToolPart.toolName,
				}
			: null;
	}
	if (
		part.state === "output-error" &&
		typeof part.errorText === "string" &&
		part.errorText.length > 0
	) {
		return localToolPart;
	}

	return null;
};

export const hasPendingLocalFolderToolCalls = (message) =>
	message.role === "assistant" &&
	message.parts.some((value) => {
		const localTool = getLocalFolderToolPart(value);
		return localTool?.part.state === "input-available";
	});

export const isLocalFolderToolContinuationMessage = (message) => {
	if (message?.role !== "assistant" || !Array.isArray(message.parts)) {
		return false;
	}

	let localToolPartCount = 0;
	let completedLocalToolPartCount = 0;
	for (const part of message.parts) {
		if (getLocalFolderToolPart(part)) {
			localToolPartCount += 1;
		}
		if (getCompletedLocalFolderToolPart(part)) {
			completedLocalToolPartCount += 1;
		}
	}

	return (
		localToolPartCount > 0 && localToolPartCount === completedLocalToolPartCount
	);
};

export const createCanonicalLocalFolderToolContinuation = ({
	completedMessages = [],
	message,
	storedMessage,
}) => {
	if (
		!isLocalFolderToolContinuationMessage(message) ||
		storedMessage?.role !== "assistant" ||
		storedMessage.id !== message.id
	) {
		throw new Error("Local folder tool continuation is invalid.");
	}

	const completedPartsByCallId = new Map();
	for (const value of message.parts) {
		const completedPart = getCompletedLocalFolderToolPart(value);
		if (!completedPart) {
			continue;
		}
		if (completedPartsByCallId.has(completedPart.part.toolCallId)) {
			throw new Error("Local folder tool continuation is ambiguous.");
		}
		completedPartsByCallId.set(completedPart.part.toolCallId, completedPart);
	}

	const storedParts = parseUiMessagePartsJson(storedMessage.partsJson);
	const previouslyCompletedCalls = new Map();
	for (const completedMessage of completedMessages) {
		if (completedMessage.role !== "assistant") continue;
		for (const value of parseUiMessagePartsJson(completedMessage.partsJson)) {
			const completedPart = getCompletedLocalFolderToolPart(value);
			if (completedPart)
				previouslyCompletedCalls.set(
					completedPart.part.toolCallId,
					completedPart.toolName,
				);
		}
	}
	const matchedCallIds = new Set();
	const parts = storedParts.map((value) => {
		const storedPart = getLocalFolderToolPart(value);
		if (!storedPart) {
			return value;
		}

		const completedPart = completedPartsByCallId.get(
			storedPart.part.toolCallId,
		);
		if (!completedPart || completedPart.toolName !== storedPart.toolName) {
			throw new Error(
				"Local folder tool continuation does not match the stored tool call.",
			);
		}
		matchedCallIds.add(storedPart.part.toolCallId);
		// Completed output is immutable, even when the SDK carries it forward.
		if (getCompletedLocalFolderToolPart(value)) return value;

		const {
			errorText: _storedErrorText,
			output: _storedOutput,
			...storedPartWithoutOutput
		} = storedPart.part;
		return completedPart.part.state === "output-error"
			? {
					...storedPartWithoutOutput,
					errorText: completedPart.part.errorText,
					state: "output-error",
				}
			: {
					...storedPartWithoutOutput,
					output: completedPart.part.output,
					state: "output-available",
				};
	});

	if (
		[...completedPartsByCallId].some(
			([id, completed]) =>
				!matchedCallIds.has(id) &&
				previouslyCompletedCalls.get(id) !== completed.toolName,
		)
	) {
		throw new Error(
			"Local folder tool continuation contains an unknown tool call.",
		);
	}

	const metadata = parseUiMessageMetadataJson(storedMessage.metadataJson);
	return {
		id: storedMessage.id,
		role: "assistant",
		parts,
		...(metadata !== undefined && { metadata }),
	};
};
