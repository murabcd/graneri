import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import {
	createWorkspace,
	otherIdentity,
	startRunAndStream,
} from "./chatRun.fixtures";

afterEach(() => vi.useRealTimers());

test("local folder tool completion canonically updates the stored assistant message", async () => {
	const { asOwner, t, workspaceId } = await createWorkspace();
	await asOwner.mutation(api.chats.saveMessage, {
		projectId: null,
		settings: DEFAULT_CHAT_SETTINGS,
		workspaceId,
		chatId: "chat-local-tool",
		message: {
			id: "assistant-local-tool",
			role: "assistant",
			partsJson: JSON.stringify([
				{ type: "reasoning", text: "I will inspect the folder." },
				{
					type: "tool-list_local_directory",
					toolCallId: "call-1",
					input: { rootIndex: 0, relativePath: "." },
					state: "input-available",
				},
			]),
			text: "",
			createdAt: 2_000,
		},
	});

	const run = await startRunAndStream({
		asOwner,
		workspaceId,
		chatId: "chat-local-tool",
		assistantMessageId: "assistant-local-tool",
		localCapabilitySession: { id: "capability-local", label: "Fixture" },
	});
	await asOwner.mutation(api.chatToolCalls.startActiveStreamToolCall, {
		workspaceId,
		chatId: "chat-local-tool",
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
		toolCallId: "call-1",
		toolName: "list_local_directory",
		inputJson: JSON.stringify({ rootIndex: 0, relativePath: "." }),
	});

	const completed = await asOwner.mutation(
		api.chats.completeLocalFolderToolMessage,
		{
			workspaceId,
			chatId: "chat-local-tool",
			message: {
				id: "assistant-local-tool",
				role: "assistant",
				partsJson: JSON.stringify([
					{
						type: "tool-list_local_directory",
						toolCallId: "call-1",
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
				]),
				text: "ignored",
				createdAt: 9_999,
			},
		},
	);

	const attachable = await asOwner.query(api.assistantRuns.getAttachableRun, {
		workspaceId,
		chatId: "chat-local-tool",
	});
	expect(attachable?.pendingLocalCapabilityToolCalls).toEqual([]);
	expect(attachable?._id).toBe(run._id);
	const resumed = await asOwner.mutation(api.chats.startActiveStream, {
		workspaceId,
		chatId: "chat-local-tool",
		runId: run._id,
		assistantMessageId: run.assistantMessageId,
	});
	expect(resumed.partsJson).toBe(completed.partsJson);
	await expect(
		asOwner.mutation(api.chats.completeLocalFolderToolMessage, {
			workspaceId,
			chatId: "chat-local-tool",
			message: {
				id: completed.messageId,
				role: completed.role,
				partsJson: completed.partsJson,
				text: completed.text,
				createdAt: completed.createdAt,
			},
		}),
	).rejects.toThrow("Local folder tool output was already accepted.");

	expect(completed.createdAt).toBe(2_000);
	expect(JSON.parse(completed.partsJson)).toEqual([
		{ type: "reasoning", text: "I will inspect the folder." },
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
	]);

	await expect(
		asOwner.mutation(api.chats.completeLocalFolderToolMessage, {
			workspaceId,
			chatId: "chat-local-tool",
			message: {
				id: "assistant-local-tool",
				role: "assistant",
				partsJson: JSON.stringify([
					{
						type: "tool-list_local_directory",
						toolCallId: "unknown-call",
						output: {
							entries: [],
							path: ".",
							nextCursor: null,
							visitedEntries: 0,
							excludedEntries: 0,
						},
						state: "output-available",
					},
				]),
				text: "",
				createdAt: 2_000,
			},
		}),
	).rejects.toThrow("Local folder tool message is invalid.");

	const completion = {
		workspaceId,
		chatId: "chat-local-tool",
		message: {
			id: "assistant-local-tool",
			role: "assistant" as const,
			partsJson: JSON.stringify([
				{
					type: "tool-list_local_directory",
					toolCallId: "call-1",
					output: {
						entries: [],
						path: ".",
						nextCursor: null,
						visitedEntries: 0,
						excludedEntries: 0,
					},
					state: "output-available",
				},
			]),
			text: "",
			createdAt: 2_000,
		},
	};
	await expect(
		t
			.withIdentity(otherIdentity)
			.mutation(api.chats.completeLocalFolderToolMessage, completion),
	).rejects.toThrow("Workspace not found.");
	await expect(
		t.mutation(api.chats.completeLocalFolderToolMessage, completion),
	).rejects.toThrow("You must be signed in to access chats.");
	await expect(
		asOwner.mutation(api.chats.completeLocalFolderToolMessage, {
			...completion,
			message: { ...completion.message, id: "stale-assistant" },
		}),
	).rejects.toThrow(
		"Local folder tool output requires its current assistant run.",
	);
	await t.run(async (ctx) =>
		ctx.db.patch(run._id, { localCapabilitySession: null }),
	);
	await expect(
		asOwner.mutation(api.chats.completeLocalFolderToolMessage, completion),
	).rejects.toThrow(
		"Local folder tool output requires its current assistant run.",
	);
});

test("local file tool continuations retain and release stored document bytes", async () => {
	vi.useFakeTimers();
	const { asOwner, t, workspaceId } = await createWorkspace();
	const storageId = await t.run((ctx) =>
		ctx.storage.store(new Blob(["%PDF-1.7"], { type: "application/pdf" })),
	);

	await asOwner.mutation(api.chats.saveMessage, {
		projectId: null,
		settings: DEFAULT_CHAT_SETTINGS,
		workspaceId,
		chatId: "chat-local-file",
		message: {
			id: "assistant-local-file",
			role: "assistant",
			partsJson: JSON.stringify([
				{
					input: {
						rootIndex: 0,
						relativePath: "report.pdf",
					},
					state: "input-available",
					toolCallId: "call-image",
					type: "tool-read_local_file",
				},
			]),
			text: "",
			createdAt: 2_000,
		},
	});

	await startRunAndStream({
		asOwner,
		workspaceId,
		chatId: "chat-local-file",
		assistantMessageId: "assistant-local-file",
		localCapabilitySession: { id: "capability-file", label: "Fixture" },
	});

	await asOwner.mutation(api.chats.completeLocalFolderToolMessage, {
		workspaceId,
		chatId: "chat-local-file",
		message: {
			id: "assistant-local-file",
			role: "assistant",
			partsJson: JSON.stringify([
				{
					input: {
						rootIndex: 0,
						relativePath: "tampered.pdf",
					},
					output: {
						file: {
							filename: "report.pdf",
							mediaType: "application/pdf",
							providerMetadata: { graneri: { storageId } },
							type: "file",
							url: "https://example.test/report.pdf",
						},
						kind: "file",
						path: "report.pdf",
						sizeBytes: 8,
					},
					state: "output-available",
					toolCallId: "call-image",
					type: "tool-read_local_file",
				},
			]),
			text: "",
			createdAt: 9_999,
		},
	});

	const references = await t.run((ctx) =>
		ctx.db
			.query("chatAttachmentReferences")
			.withIndex("by_storageId", (q) => q.eq("storageId", storageId))
			.collect(),
	);
	expect(references).toHaveLength(1);

	await asOwner.mutation(api.chats.remove, {
		workspaceId,
		chatId: "chat-local-file",
	});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
});
