import { describe, expect, it } from "vitest";
import { getRichTextContent } from "../src/lib/note-document-content";

type NoteContentEditor = Parameters<typeof getRichTextContent>[0]["editor"];

const createEditor = ({ html, markdown }: { html: string; markdown: string }) =>
	({
		getHTML: () => html,
		getMarkdown: () => markdown,
		getText: () => "",
	}) satisfies NoteContentEditor;

describe("note document content", () => {
	it("uses searchable text when the editor is empty", () => {
		expect(
			getRichTextContent({
				editor: createEditor({ html: "<p></p>", markdown: "" }),
				searchableText: "First paragraph\n\nSecond paragraph",
				title: "",
			}),
		).toEqual({
			html: "<article><p>First paragraph</p><p>Second paragraph</p></article>",
			text: "First paragraph\n\nSecond paragraph",
		});
	});
});
