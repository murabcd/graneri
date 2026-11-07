import type { Editor, JSONContent } from "@tiptap/core";
import { useConvex } from "convex/react";
import * as React from "react";
import { toast } from "sonner";
import { logError } from "@/lib/logger";
import { getPlainTextContent } from "@/lib/note-document-content";
import {
	requestEnhancedStructuredNote,
	requestTemplateStructuredNote,
} from "@/lib/note-template-application";
import {
	isEnhancedNoteTemplate,
	type NoteTemplate,
} from "@/lib/note-templates";
import {
	structuredNoteToDocument,
	structuredNoteToSearchableText,
} from "@/lib/structured-note";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";

export type StructuredNoteCommit = {
	noteId: Id<"notes">;
	document: JSONContent;
	searchableText: string;
	templateSlug: string;
	title: string;
};

/** While running, the editor is read-only, autosave pauses, and the streamed preview replaces the body. */
export type NoteStructuredRewriteState =
	| { status: "idle" }
	| { status: "running"; streamedMarkdown: string };

const IDLE_REWRITE: NoteStructuredRewriteState = { status: "idle" };

const reportRewriteError = (message: string, error: unknown) => {
	logError({ event: "client.error", error, message });
	toast.error(message);
};

/**
 * Runs one structured rewrite (template apply or transcript enhancement) at a
 * time for the open note. The run ref is the synchronous re-entry guard.
 * Navigating to another note or unmounting abandons the run, so its result is
 * never committed to a note the user has left.
 */
export const useNoteStructuredRewrite = ({
	activeWorkspaceId,
	commit,
	editor,
	latestNoteIdRef,
	noteId,
	preserveTitle,
	readEditorState,
}: {
	activeWorkspaceId: Id<"workspaces"> | null;
	commit: (note: StructuredNoteCommit) => Promise<void>;
	editor: Editor | null;
	/** The note the page shows now, which may be newer than a stale callback's `noteId`. */
	latestNoteIdRef: React.RefObject<Id<"notes"> | null>;
	noteId: Id<"notes"> | null;
	/** Calendar-backed notes keep their event title. */
	preserveTitle: boolean;
	readEditorState: () => { title: string; searchableText: string };
}) => {
	const convex = useConvex();
	const [rewriteState, setRewriteState] =
		React.useState<NoteStructuredRewriteState>(IDLE_REWRITE);
	const runRef = React.useRef<object | null>(null);
	const isRunning = rewriteState.status === "running";

	React.useEffect(() => {
		// Tiptap editability is imperative editor state owned by the rewrite.
		editor?.setEditable(!isRunning);
	}, [editor, isRunning]);

	React.useEffect(() => {
		void noteId;
		return () => {
			if (!runRef.current) {
				return;
			}
			runRef.current = null;
			setRewriteState(IDLE_REWRITE);
		};
	}, [noteId]);

	const begin = React.useCallback(
		(targetNoteId: Id<"notes">) => {
			if (runRef.current) {
				return null;
			}
			const run = {};
			runRef.current = run;
			setRewriteState({ status: "running", streamedMarkdown: "" });
			return {
				isCurrent: () =>
					runRef.current === run && latestNoteIdRef.current === targetNoteId,
				setStreamedMarkdown: (streamedMarkdown: string) => {
					if (runRef.current === run) {
						setRewriteState({ status: "running", streamedMarkdown });
					}
				},
				end: () => {
					if (runRef.current === run) {
						runRef.current = null;
						setRewriteState(IDLE_REWRITE);
					}
				},
			};
		},
		[latestNoteIdRef],
	);

	const applyTemplate = React.useCallback(
		async (template: NoteTemplate) => {
			if (!editor || !noteId || runRef.current) {
				return false;
			}

			const { title, searchableText } = readEditorState();
			const serializedText = getPlainTextContent({
				editor,
				title,
				searchableText,
			});
			if (!serializedText.trim()) {
				toast("Nothing to rewrite yet");
				return false;
			}

			if (!activeWorkspaceId) {
				return false;
			}

			const rewrite = begin(noteId);
			if (!rewrite) {
				return false;
			}

			try {
				const latestTranscript = await convex.query(
					api.transcriptSessions.getLatestTextForNote,
					{ noteId },
				);
				const transcript = latestTranscript?.text.trim() || undefined;
				const transcriptionLanguage =
					latestTranscript?.transcriptionLanguage ?? null;
				let structuredNote: Parameters<typeof structuredNoteToDocument>[0];
				let nextTitle = title;

				if (isEnhancedNoteTemplate(template)) {
					const enhancedNote = await requestEnhancedStructuredNote({
						title,
						noteText: serializedText,
						transcript,
						transcriptionLanguage,
					});
					structuredNote = enhancedNote;
					nextTitle = preserveTitle
						? title
						: enhancedNote.title.trim() || title;
				} else {
					structuredNote = await requestTemplateStructuredNote({
						title,
						noteText: serializedText,
						transcript,
						transcriptionLanguage,
						template,
						onMarkdown: rewrite.setStreamedMarkdown,
					});
				}

				if (!rewrite.isCurrent()) {
					return false;
				}
				await commit({
					noteId,
					document: structuredNoteToDocument(structuredNote),
					searchableText: structuredNoteToSearchableText(structuredNote),
					templateSlug: template.slug,
					title: nextTitle,
				});
				toast.success(`Rewrote note with ${template.name}`);

				return true;
			} catch (error) {
				if (rewrite.isCurrent()) {
					reportRewriteError("Failed to rewrite note with template", error);
				}
				return false;
			} finally {
				rewrite.end();
			}
		},
		[
			activeWorkspaceId,
			begin,
			commit,
			convex,
			editor,
			noteId,
			preserveTitle,
			readEditorState,
		],
	);

	const enhanceTranscript = React.useCallback(
		async (transcript: string, transcriptionLanguage: string | null) => {
			const targetNoteId = latestNoteIdRef.current ?? noteId;
			if (
				!editor ||
				!transcript.trim() ||
				!activeWorkspaceId ||
				!targetNoteId
			) {
				return;
			}

			const rewrite = begin(targetNoteId);
			if (!rewrite) {
				return;
			}

			try {
				const { title, searchableText } = readEditorState();
				const enhancedNote = await requestEnhancedStructuredNote({
					title,
					rawNotes: searchableText,
					transcript,
					transcriptionLanguage,
				});
				if (!rewrite.isCurrent()) {
					return;
				}
				await commit({
					noteId: targetNoteId,
					document: structuredNoteToDocument(enhancedNote),
					searchableText: structuredNoteToSearchableText(enhancedNote),
					templateSlug: "enhanced",
					title: preserveTitle ? title : enhancedNote.title.trim() || title,
				});
				toast.success("Structured notes ready");
			} catch (error) {
				reportRewriteError("Failed to enhance transcript", error);
				throw error;
			} finally {
				rewrite.end();
			}
		},
		[
			activeWorkspaceId,
			begin,
			commit,
			editor,
			latestNoteIdRef,
			noteId,
			preserveTitle,
			readEditorState,
		],
	);

	return { applyTemplate, enhanceTranscript, rewriteState };
};
