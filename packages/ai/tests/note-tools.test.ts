import { describe, expect, it, vi } from "vitest";
import {
	buildNoteToolDefinitions,
	NOTE_SEARCH_QUERY_MAX_LENGTH,
	NOTE_SEARCH_RESULT_LIMIT,
} from "../src/note-tools.mjs";

describe("note tools", () => {
	it("enforces bounded search and read input at the tool boundary", () => {
		const definitions = buildNoteToolDefinitions({
			searchNotes: vi.fn(),
			getNote: vi.fn(),
		});
		const searchDefinition = definitions.find(
			(definition) => definition.name === "search_notes",
		);
		const readDefinition = definitions.find(
			(definition) => definition.name === "get_note",
		);

		expect(
			searchDefinition?.inputSchema.safeParse({
				query: "x".repeat(NOTE_SEARCH_QUERY_MAX_LENGTH + 1),
			}).success,
		).toBe(false);
		expect(
			searchDefinition?.inputSchema.safeParse({
				query: "roadmap",
				limit: NOTE_SEARCH_RESULT_LIMIT + 1,
			}).success,
		).toBe(false);
		expect(
			searchDefinition?.inputSchema.safeParse({
				query: "roadmap",
				limit: NOTE_SEARCH_RESULT_LIMIT,
			}).success,
		).toBe(true);
		expect(
			readDefinition?.inputSchema.safeParse({ noteId: "note-1", offset: -1 })
				.success,
		).toBe(false);
		expect(readDefinition?.policy).toMatchObject({
			access: "read",
			approval: "not_required",
			provider: "graneri-notes",
		});
	});
});
