import { type Editor, Mark, mergeAttributes } from "@tiptap/core";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";

declare module "@tiptap/core" {
	interface Commands<ReturnType> {
		noteComment: {
			setNoteComment: (attributes: { threadId: string }) => ReturnType;
			unsetNoteComment: () => ReturnType;
		};
	}
}

type NoteCommentOptions = {
	onThreadClick?: (threadId: string) => void;
};

export const NoteComment = Mark.create<NoteCommentOptions>({
	name: "noteComment",

	priority: 900,

	inclusive: false,

	keepOnSplit: false,

	addOptions() {
		return {
			onThreadClick: undefined,
		};
	},

	addAttributes() {
		return {
			threadId: {
				default: null,
				parseHTML: (element) =>
					element.getAttribute("data-note-comment-thread-id"),
				renderHTML: (attributes) =>
					attributes.threadId
						? {
								"data-note-comment-thread-id": attributes.threadId,
							}
						: {},
			},
		};
	},

	parseHTML() {
		return [
			{ tag: "span[data-note-comment-thread-id]" },
			{ tag: "mark[data-note-comment-thread-id]" },
		];
	},

	renderHTML({ HTMLAttributes }) {
		return [
			"span",
			mergeAttributes(HTMLAttributes, {
				class: "note-comment-anchor",
			}),
			0,
		];
	},

	renderMarkdown(node, helpers) {
		return helpers.renderChildren(node.content || []);
	},

	addCommands() {
		return {
			setNoteComment:
				(attributes) =>
				({ commands }) =>
					commands.setMark(this.name, attributes),
			unsetNoteComment:
				() =>
				({ commands }) =>
					commands.unsetMark(this.name),
		};
	},

	addProseMirrorPlugins() {
		return [
			new Plugin({
				props: {
					handleClick: (_view, _pos, event) => {
						const target =
							event.target instanceof HTMLElement
								? event.target.closest<HTMLElement>(
										"[data-note-comment-thread-id]",
									)
								: null;
						const threadId = target?.dataset.noteCommentThreadId?.trim();

						if (!threadId) {
							return false;
						}

						if (!this.options.onThreadClick) {
							return false;
						}

						this.options.onThreadClick(threadId);
						return true;
					},
				},
			}),
		];
	},
});

export type TrackedEditorRange = {
	/** The range mapped through every transaction since tracking began, or null when it collapsed or the editor is gone. */
	resolve: () => { from: number; to: number } | null;
	dispose: () => void;
};

/**
 * Follows a document range across asynchronous work so a mark applied after an
 * await lands on the same text the user selected, even if the document changed.
 */
export const trackEditorRange = (
	editor: Editor,
	range: { from: number; to: number },
): TrackedEditorRange => {
	const mapping = new Mapping();
	const handleTransaction = ({ transaction }: { transaction: Transaction }) => {
		if (transaction.docChanged) {
			mapping.appendMapping(transaction.mapping);
		}
	};
	editor.on("transaction", handleTransaction);
	let disposed = false;
	const dispose = () => {
		if (disposed) {
			return;
		}
		disposed = true;
		editor.off("transaction", handleTransaction);
	};

	return {
		resolve: () => {
			if (editor.isDestroyed) {
				return null;
			}
			const from = mapping.mapResult(range.from, 1);
			const to = mapping.mapResult(range.to, -1);
			if (from.deleted && to.deleted) {
				return null;
			}
			return from.pos < to.pos ? { from: from.pos, to: to.pos } : null;
		},
		dispose,
	};
};
