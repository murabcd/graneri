import { CHAT_MODE } from "@workspace/ai/chat-mode";
import { DEFAULT_CHAT_SETTINGS } from "@workspace/ai/chat-settings";
import { DEFAULT_CHAT_MODEL_ID } from "@workspace/ai/models";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { readAssistantRunJob } from "./assistantRunJobState";
import {
	readAutomationObservedResult,
	readAutomationRunResultText,
} from "./automationResultStore";
import { writeChatPayload } from "./chatPayloads";
import { insertTestNote } from "./noteDocument.fixtures";
import schema from "./schema";
import { modules } from "./test.setup";

const ownerIdentity = {
	issuer: "https://graneri.test",
	subject: "owner-subject",
	tokenIdentifier: "test|owner",
	name: "Owner",
	email: "owner@example.com",
};

const legacyNoteContent = JSON.stringify({
	type: "doc",
	content: [
		{ type: "paragraph", content: [{ type: "text", text: "Legacy body" }] },
	],
});

afterEach(() => {
	vi.useRealTimers();
});

const createFixture = () => convexTest(schema, modules);
type Fixture = ReturnType<typeof createFixture>;

const seedLegacyRows = async (t: Fixture) =>
	await t.run(async (ctx) => {
		const now = 1_000;
		const workspaceId = await ctx.db.insert("workspaces", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			name: "Workspace",
			normalizedName: "workspace",
			createdAt: now,
			updatedAt: now,
		});
		const noteId = await insertTestNote(ctx, {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			starredSortOrder: 0,
			title: "Legacy note",
			content: legacyNoteContent,
			searchableText: "Legacy body",
			visibility: "private",
			isArchived: false,
			createdAt: now,
			updatedAt: now,
		});
		// Rewind the note to the pre-split shape: content on the index row only.
		const document = await ctx.db
			.query("noteDocuments")
			.withIndex("by_noteId", (q) => q.eq("noteId", noteId))
			.unique();
		const contentRow = await ctx.db
			.query("noteContents")
			.withIndex("by_noteId", (q) => q.eq("noteId", noteId))
			.unique();
		if (!document || !contentRow) throw new Error("Seed note is incomplete.");
		await ctx.db.delete(contentRow._id);
		await ctx.db.patch(document._id, { content: legacyNoteContent });

		const revisionId = await ctx.db.insert("noteRevisions", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			noteId,
			authorName: "Owner",
			title: "Legacy revision",
			content: legacyNoteContent,
			searchableText: "Legacy revision body",
			createdAt: now,
		});

		const automationId = await ctx.db.insert("automations", {
			projectId: null,
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			title: "Daily review",
			prompt: "Review the workspace.",
			model: DEFAULT_CHAT_MODEL_ID,
			reasoningEffort: "medium",
			serviceTier: "auto",
			webSearchEnabled: false,
			appsEnabled: true,
			appSources: [],
			destination: "standalone",
			deliveryPolicy: "meaningful_change",
			schedule: {
				kind: "recurring",
				rrule: "FREQ=DAILY",
				startsAt: "2020-01-01T09:00:00",
				timezone: "UTC",
			},
			targetKind: "workspace",
			targetLabel: "Workspace",
			lastObservedResult: "Previous observation",
			chatId: "automation-chat",
			isPaused: false,
			isCompleted: false,
			createdAt: now,
			updatedAt: now,
		});
		const automationRunId = await ctx.db.insert("automationRuns", {
			automationId,
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			chatId: "automation-chat",
			scheduledFor: now,
			reason: "scheduled",
			status: "completed",
			startedAt: now,
			resultText: "Legacy run result",
			resultSummary: "Legacy run result",
			isUnread: false,
			createdAt: now,
			updatedAt: now,
		});

		const chatId = await ctx.db.insert("chats", {
			projectId: null,
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			...DEFAULT_CHAT_SETTINGS,
			chatId: "chat-1",
			starredSortOrder: 0,
			title: "Chat",
			preview: "",
			isArchived: false,
			createdAt: now,
			updatedAt: now,
			lastMessageAt: now,
		});
		const assistantRunId = await ctx.db.insert("assistantRuns", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			workspaceId,
			chatId,
			assistantMessageId: "assistant-1",
			producer: "convex",
			localCapabilitySession: null,
			status: "running",
			model: DEFAULT_CHAT_MODEL_ID,
			serviceTier: "auto",
			startedAt: now,
			updatedAt: now,
		});
		const runJobId = await ctx.db.insert("assistantRunJobs", {
			ownerTokenIdentifier: ownerIdentity.tokenIdentifier,
			runId: assistantRunId,
			authorName: "Owner",
			googleAuthUserId: null,
			messages: await writeChatPayload(ctx, `${assistantRunId}:messages`, "[]"),
			job: {
				instructions: "Legacy instructions",
				chatMode: CHAT_MODE.DEFAULT,
				webSearchEnabled: false,
				appToolScope: "disabled",
				selectedSourceIds: [],
				defaultTimezone: "UTC",
				model: DEFAULT_CHAT_MODEL_ID,
				reasoningEffort: "medium",
				serviceTier: "auto",
			},
			execution: {
				assistantMessageId: "assistant-1",
				completedStepCount: 0,
				usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
			},
			createdAt: now,
			updatedAt: now,
		});

		return {
			automationId,
			automationRunId,
			noteId,
			revisionId,
			runJobId,
			workspaceId,
		};
	});

const verifyTable = async (
	t: Fixture,
	table:
		| "noteDocuments"
		| "noteRevisions"
		| "assistantRunJobs"
		| "automations"
		| "automationRuns",
) => {
	let cursor: string | null = null;
	let legacyCount = 0;
	for (;;) {
		const page: {
			continueCursor: string;
			isDone: boolean;
			legacyCount: number;
		} = await t.query(internal.documentSplitMigration.verify, {
			table,
			paginationOpts: { cursor, numItems: 10 },
		});
		legacyCount += page.legacyCount;
		if (page.isDone) return legacyCount;
		cursor = page.continueCursor;
	}
};

test("document split migration moves every legacy field without changing reads", async () => {
	vi.useFakeTimers();
	const t = createFixture();
	const asOwner = t.withIdentity(ownerIdentity);
	const seeded = await seedLegacyRows(t);

	const readAll = async () => ({
		note: await asOwner.query(api.notes.get, {
			id: seeded.noteId,
			workspaceId: seeded.workspaceId,
		}),
		revision: await asOwner.query(api.noteVersions.get, {
			id: seeded.noteId,
			versionId: seeded.revisionId,
			workspaceId: seeded.workspaceId,
		}),
		results: await t.run(async (ctx) => {
			const automation = await ctx.db.get(seeded.automationId);
			const run = await ctx.db.get(seeded.automationRunId);
			const runJob = await ctx.db.get(seeded.runJobId);
			if (!automation || !run || !runJob) throw new Error("Seed missing.");
			return {
				observed: await readAutomationObservedResult(ctx, automation),
				runResult: await readAutomationRunResultText(ctx, run),
				instructions: (await readAssistantRunJob(ctx, runJob)).instructions,
			};
		}),
	});

	// Reads fall back to legacy fields before the migration runs.
	const before = await readAll();
	expect(before.note?.content).toBe(legacyNoteContent);
	expect(before.revision).toMatchObject({
		content: legacyNoteContent,
		searchableText: "Legacy revision body",
	});
	expect(before.results).toEqual({
		observed: "Previous observation",
		runResult: "Legacy run result",
		instructions: "Legacy instructions",
	});

	await t.mutation(internal.documentSplitMigration.start, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);

	for (const table of [
		"noteDocuments",
		"noteRevisions",
		"assistantRunJobs",
		"automations",
		"automationRuns",
	] as const) {
		expect(await verifyTable(t, table)).toBe(0);
	}
	expect(await readAll()).toEqual(before);

	// Running the backfill again is a no-op.
	await t.mutation(internal.documentSplitMigration.start, {});
	await t.finishAllScheduledFunctions(vi.runAllTimers);
	expect(await readAll()).toEqual(before);
	const sideTableCounts = await t.run(async (ctx) => ({
		noteContents: (await ctx.db.query("noteContents").collect()).length,
		noteRevisionContents: (await ctx.db.query("noteRevisionContents").collect())
			.length,
		automationRunResults: (await ctx.db.query("automationRunResults").collect())
			.length,
		automationObservedResults: (
			await ctx.db.query("automationObservedResults").collect()
		).length,
	}));
	expect(sideTableCounts).toEqual({
		noteContents: 1,
		noteRevisionContents: 1,
		automationRunResults: 1,
		automationObservedResults: 1,
	});
});

test("note autosave writes content to the side table and clears the legacy field", async () => {
	const t = createFixture();
	const asOwner = t.withIdentity(ownerIdentity);
	const seeded = await seedLegacyRows(t);
	const nextContent = JSON.stringify({
		type: "doc",
		content: [
			{ type: "paragraph", content: [{ type: "text", text: "Edited" }] },
		],
	});

	await asOwner.mutation(api.notes.save, {
		workspaceId: seeded.workspaceId,
		id: seeded.noteId,
		title: "Legacy note",
		content: nextContent,
		searchableText: "Edited",
	});

	const stored = await t.run(async (ctx) => ({
		document: await ctx.db
			.query("noteDocuments")
			.withIndex("by_noteId", (q) => q.eq("noteId", seeded.noteId))
			.unique(),
		content: await ctx.db
			.query("noteContents")
			.withIndex("by_noteId", (q) => q.eq("noteId", seeded.noteId))
			.unique(),
	}));
	expect(stored.document?.content).toBeUndefined();
	expect(stored.content?.content).toBe(nextContent);
});
