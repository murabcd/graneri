import { describe, expect, it } from "vitest";
import { localCommandExecutionResultSchema } from "../src/local-execution-contract.mjs";
import {
	createCanonicalLocalFolderToolContinuation,
	isLocalFolderToolContinuationMessage,
	isLocalFolderToolName,
	LOCAL_FOLDER_TOOL_NAMES,
} from "../src/local-folder-tool-contract.mjs";
import {
	buildLocalFolderToolConfigs,
	LOCAL_FOLDER_TOOL_UI_METADATA,
} from "../src/local-folder-tool-definitions.mjs";
import { toolUiMetadata } from "../src/tool-ui-metadata.mjs";

const completedMessage = {
	id: "assistant-1",
	role: "assistant",
	parts: [
		{
			type: "tool-list_local_directory",
			toolCallId: "call-1",
			input: { rootIndex: 0, relativePath: "." },
			output: {
				entries: [{ name: "meeting.txt", type: "file" }],
				path: ".",
				nextCursor: null,
				visitedEntries: 1,
				excludedEntries: 0,
			},
			state: "output-available",
		},
	],
};

const completedCommandMessage = {
	id: "assistant-command",
	role: "assistant",
	parts: [
		{
			type: "tool-run_local_command",
			toolCallId: "call-command",
			input: { command: "pwd", rootIndex: 0 },
			output: {
				exitCode: 0,
				stderr: "",
				stdout: "/workspace\n",
				totalDurationMs: 12,
				truncated: false,
			},
			state: "output-available",
		},
	],
};

describe("local folder tool contract", () => {
	it("ignores completed earlier segments without accepting unknown calls or changing saved outputs", () => {
		const previous = completedMessage.parts[0];
		const current = {
			...previous,
			toolCallId: "call-current",
			state: "input-available",
			output: undefined,
		};
		const storedMessage = {
			id: "assistant-current",
			role: "assistant" as const,
			partsJson: JSON.stringify([current]),
		};
		const completedMessages = [
			{
				id: "assistant-1",
				role: "assistant" as const,
				partsJson: JSON.stringify([previous]),
			},
		];
		const message = {
			id: storedMessage.id,
			role: "assistant",
			parts: [previous, { ...previous, toolCallId: "call-current" }],
		};
		expect(
			createCanonicalLocalFolderToolContinuation({
				message,
				storedMessage,
				completedMessages,
			}).parts,
		).toEqual([{ ...previous, toolCallId: "call-current" }]);
		expect(() =>
			createCanonicalLocalFolderToolContinuation({
				message: {
					...message,
					parts: [...message.parts, { ...previous, toolCallId: "unknown" }],
				},
				storedMessage,
				completedMessages,
			}),
		).toThrow("unknown tool call");
		const alreadySaved = {
			...storedMessage,
			partsJson: JSON.stringify([previous, current]),
		};
		const tampered = {
			...previous,
			output: { ...previous.output, path: "tampered" },
		};
		expect(
			createCanonicalLocalFolderToolContinuation({
				message: { ...message, parts: [tampered, message.parts[1]] },
				storedMessage: alreadySaved,
			}).parts[0],
		).toEqual(previous);
	});
	it("owns the canonical local tool name catalog", () => {
		expect(isLocalFolderToolName("list_local_directory")).toBe(true);
		expect(isLocalFolderToolName("get_shared_local_folders")).toBe(false);
		expect(isLocalFolderToolName("inspect_local_image")).toBe(false);
		expect(isLocalFolderToolName("search_local_images")).toBe(false);
		expect(isLocalFolderToolName("search_notes")).toBe(false);

		const configs = buildLocalFolderToolConfigs([
			{ name: "shared", path: "/Users/test/Documents/shared" },
		]);
		expect(Object.keys(configs)).toEqual(LOCAL_FOLDER_TOOL_NAMES);
		for (const toolName of LOCAL_FOLDER_TOOL_NAMES) {
			expect(toolUiMetadata[toolName]).toBe(
				LOCAL_FOLDER_TOOL_UI_METADATA[toolName],
			);
		}
	});

	it("recognizes only completed local folder tool continuations", () => {
		expect(isLocalFolderToolContinuationMessage(completedMessage)).toBe(true);
		expect(
			isLocalFolderToolContinuationMessage({
				...completedMessage,
				parts: completedMessage.parts.map((part) => ({
					...part,
					output: undefined,
					state: "input-available",
				})),
			}),
		).toBe(false);
		expect(
			isLocalFolderToolContinuationMessage({
				...completedMessage,
				parts: completedMessage.parts.map((part) => ({
					...part,
					type: "tool-search_notes",
				})),
			}),
		).toBe(false);
	});

	it("accepts only the semantic local command output contract", () => {
		expect(
			localCommandExecutionResultSchema.parse({
				exitCode: 0,
				stderr: "",
				stdout: "/workspace\n",
				truncated: false,
			}),
		).toEqual({
			exitCode: 0,
			stderr: "",
			stdout: "/workspace\n",
			truncated: false,
		});
		expect(() =>
			localCommandExecutionResultSchema.parse({
				exitCode: 0,
				sandbox: "just-bash-overlay",
				stderr: "",
				stdout: "/workspace\n",
				truncated: false,
			}),
		).toThrow();
		expect(isLocalFolderToolContinuationMessage(completedCommandMessage)).toBe(
			true,
		);
		expect(
			isLocalFolderToolContinuationMessage({
				...completedCommandMessage,
				parts: completedCommandMessage.parts.map((part) => ({
					...part,
					output: {
						...part.output,
						sandbox: "just-bash-overlay",
					},
				})),
			}),
		).toBe(false);
	});

	it("applies only output fields to the stored assistant tool call", () => {
		expect(
			createCanonicalLocalFolderToolContinuation({
				message: {
					...completedMessage,
					parts: [
						{
							...completedMessage.parts[0],
							input: { rootIndex: 9, relativePath: "tampered" },
						},
					],
				},
				storedMessage: {
					id: "assistant-1",
					role: "assistant",
					partsJson: JSON.stringify([
						{ type: "reasoning", text: "Need to inspect the folder." },
						{
							type: "tool-list_local_directory",
							toolCallId: "call-1",
							input: { rootIndex: 0, relativePath: "." },
							state: "input-available",
						},
					]),
					metadataJson: JSON.stringify({ model: "gpt-5.6" }),
				},
			}),
		).toEqual({
			id: "assistant-1",
			role: "assistant",
			metadata: { model: "gpt-5.6" },
			parts: [
				{ type: "reasoning", text: "Need to inspect the folder." },
				{
					type: "tool-list_local_directory",
					toolCallId: "call-1",
					input: { rootIndex: 0, relativePath: "." },
					output: {
						entries: [{ name: "meeting.txt", type: "file" }],
						path: ".",
						nextCursor: null,
						visitedEntries: 1,
						excludedEntries: 0,
					},
					state: "output-available",
				},
			],
		});
	});

	it("rejects output for a different stored tool call", () => {
		expect(() =>
			createCanonicalLocalFolderToolContinuation({
				message: completedMessage,
				storedMessage: {
					id: "assistant-1",
					role: "assistant",
					partsJson: JSON.stringify([
						{
							type: "tool-list_local_directory",
							toolCallId: "different-call",
							input: { rootIndex: 0, relativePath: "." },
							state: "input-available",
						},
					]),
				},
			}),
		).toThrow("does not match the stored tool call");
	});
});
