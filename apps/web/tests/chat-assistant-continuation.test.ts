import { describe, expect, it } from "vitest";
import { createCanonicalChatAssistantContinuation } from "../server/chat-assistant-continuation";

describe("chat assistant continuation", () => {
	it("targets the run-owned segment when the renderer still carries the original assistant id", () => {
		const tool = {
			type: "tool-list_local_directory" as const,
			toolCallId: "local",
			state: "input-available" as const,
			input: { rootIndex: 0, relativePath: "." },
		};
		const message = createCanonicalChatAssistantContinuation({
			approval: null,
			userQuestion: null,
			localFolderToolContinuation: {
				id: "original",
				role: "assistant",
				parts: [
					{ type: "text", text: "Earlier segment" },
					{ ...tool, state: "output-error", errorText: "Permission denied" },
				],
			},
			storedMessage: {
				id: "current",
				role: "assistant",
				partsJson: JSON.stringify([tool]),
			},
		});
		expect(message).toEqual({
			id: "current",
			role: "assistant",
			parts: [
				{ ...tool, state: "output-error", errorText: "Permission denied" },
			],
		});
	});
	it("preserves approval responses and desktop-local outputs from the same step", () => {
		const message = createCanonicalChatAssistantContinuation({
			approval: {
				response: {
					approvalId: "approval-1",
					approved: true,
					assistantMessageId: "assistant-1",
					input: { noteId: "tampered" },
					toolCallId: "approval-call",
					toolName: "delete_note",
				},
				responses: [
					{
						approvalId: "approval-1",
						approved: true,
						assistantMessageId: "assistant-1",
						input: { noteId: "tampered" },
						toolCallId: "approval-call",
						toolName: "delete_note",
					},
				],
			},
			localFolderToolContinuation: {
				id: "assistant-1",
				role: "assistant",
				parts: [
					{
						type: "tool-list_local_directory",
						toolCallId: "local-call",
						input: { rootIndex: 99, relativePath: "tampered" },
						output: {
							entries: [{ name: "meeting.txt", type: "file" }],
							path: ".",
							nextCursor: null,
							visitedEntries: 1,
							excludedEntries: 0,
						},
						state: "output-available",
					},
					{
						type: "tool-delete_note",
						toolCallId: "approval-call",
						input: { noteId: "tampered" },
						state: "approval-responded",
						approval: {
							id: "approval-1",
							approved: true,
						},
					},
				],
			},
			userQuestion: null,
			storedMessage: {
				id: "assistant-1",
				role: "assistant",
				partsJson: JSON.stringify([
					{
						type: "tool-list_local_directory",
						toolCallId: "local-call",
						input: { rootIndex: 0, relativePath: "." },
						state: "input-available",
					},
					{
						type: "tool-delete_note",
						toolCallId: "approval-call",
						input: { noteId: "note-1" },
						state: "approval-requested",
						approval: { id: "approval-1" },
					},
				]),
			},
		});

		expect(message.parts).toEqual([
			{
				type: "tool-list_local_directory",
				toolCallId: "local-call",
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
			{
				type: "tool-delete_note",
				toolCallId: "approval-call",
				input: { noteId: "note-1" },
				state: "approval-responded",
				approval: {
					id: "approval-1",
					approved: true,
					reason: "Approved by user.",
				},
			},
		]);
	});

	it("keeps questionnaire answers inside their assistant tool part", () => {
		const message = createCanonicalChatAssistantContinuation({
			approval: null,
			localFolderToolContinuation: null,
			storedMessage: {
				id: "assistant-question",
				role: "assistant",
				partsJson: JSON.stringify([
					{
						type: "tool-request_user_input",
						toolCallId: "question-call",
						state: "input-available",
						input: {
							questions: [
								{
									id: "sources",
									question: "Which sources may I use?",
									options: [
										{ label: "Notes", description: "Use connected notes." },
										{ label: "Files", description: "Use workspace files." },
										{ label: "Web", description: "Use online sources." },
									],
								},
							],
						},
					},
				]),
			},
			userQuestion: {
				answer: "> Which sources may I use?\nFiles, Web",
				decision: {
					type: "user_question",
					assistantMessageId: "assistant-question",
					toolCallId: "question-call",
					questions: [
						{
							id: "sources",
							question: "Which sources may I use?",
							options: [
								{ label: "Notes", description: "Use connected notes." },
								{ label: "Files", description: "Use workspace files." },
								{ label: "Web", description: "Use online sources." },
							],
						},
					],
				},
			},
		});

		expect(message).toMatchObject({
			role: "assistant",
			parts: [
				{
					state: "output-available",
					output: {
						answer: "> Which sources may I use?\nFiles, Web",
					},
				},
			],
		});
	});
});
