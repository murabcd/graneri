import type { NoteReference } from "@workspace/ai/note-tools";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { SummarySection } from "@workspace/ui/components/summary-section";
import { cn } from "cn";
import { FileText, Globe2 } from "lucide-react";
import { FileAttachmentGlyph } from "@/components/ai-elements/file-attachment-type-icon";
import { AppSourceIcon } from "@/components/app-source-icon";
import {
	type ChatSummaryArtifact,
	type ChatSummaryContent,
	type ChatSummarySource,
	getChatSummarySourceKey,
} from "@/lib/chat-summary-content";

const SUMMARY_ROW_CLASS_NAME =
	"flex h-8 w-full min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-md px-2 text-start text-sm text-muted-foreground";

export function ChatSummaryOverview({
	content,
	onOpenNote,
}: {
	content: ChatSummaryContent;
	onOpenNote: (note: NoteReference) => void;
}) {
	return (
		<ScrollArea
			className="min-h-0 flex-1"
			reserveScrollbarGap
			viewportClassName="overflow-x-hidden [&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full"
		>
			<div className="flex flex-col gap-2 px-3 py-4">
				<SummarySection title="Artifacts">
					{content.artifacts.length > 0 ? (
						<div className="flex min-w-0 flex-col gap-0.5 overflow-hidden">
							{content.artifacts.map((artifact) => (
								<SummaryArtifactRow
									key={artifact.identity}
									artifact={artifact}
								/>
							))}
						</div>
					) : (
						<p className="px-2 py-1.5 text-xs text-muted-foreground">
							View and open files
						</p>
					)}
				</SummarySection>
				<SummarySection title="Sources">
					{content.sources.length > 0 ? (
						<div className="flex min-w-0 flex-col gap-0.5 overflow-hidden">
							{content.sources.map((source) => (
								<SummarySourceRow
									key={getChatSummarySourceKey(source)}
									source={source}
									onOpenNote={onOpenNote}
								/>
							))}
						</div>
					) : (
						<p className="px-2 py-1.5 text-xs text-muted-foreground">
							No sources yet
						</p>
					)}
				</SummarySection>
			</div>
		</ScrollArea>
	);
}

function SummaryArtifactRow({ artifact }: { artifact: ChatSummaryArtifact }) {
	return (
		<div
			className={SUMMARY_ROW_CLASS_NAME}
			title={artifact.filename || "Attached file"}
		>
			<FileAttachmentGlyph className="size-4" file={artifact} />
			<span className="min-w-0 flex-1 basis-0 truncate">
				{artifact.filename || "Attached file"}
			</span>
		</div>
	);
}

function SummarySourceRow({
	source,
	onOpenNote,
}: {
	source: ChatSummarySource;
	onOpenNote: (note: NoteReference) => void;
}) {
	if (source.kind === "app") {
		return (
			<div className={SUMMARY_ROW_CLASS_NAME} title={source.title}>
				<AppSourceIcon provider={source.provider} className="size-4 shrink-0" />
				<span className="min-w-0 flex-1 basis-0 truncate">{source.title}</span>
			</div>
		);
	}

	if (source.kind === "file") {
		return (
			<div
				className={SUMMARY_ROW_CLASS_NAME}
				title={source.filename || "Attached file"}
			>
				<FileAttachmentGlyph className="size-4" file={source} />
				<span className="min-w-0 flex-1 basis-0 truncate">
					{source.filename || "Attached file"}
				</span>
			</div>
		);
	}

	if (source.kind === "web-search") {
		return (
			<div className={SUMMARY_ROW_CLASS_NAME} title={source.title}>
				<Globe2 className="size-4 shrink-0" />
				<span className="min-w-0 flex-1 basis-0 truncate">{source.title}</span>
			</div>
		);
	}

	return (
		<button
			type="button"
			className={cn(
				SUMMARY_ROW_CLASS_NAME,
				"cursor-pointer hover:bg-accent focus-visible:outline-ring",
			)}
			title={source.title}
			onClick={() =>
				onOpenNote({ noteId: source.sourceId, title: source.title })
			}
		>
			<FileText aria-hidden="true" className="size-4 shrink-0 text-blue-400" />
			<span className="min-w-0 flex-1 basis-0 truncate">{source.title}</span>
		</button>
	);
}
