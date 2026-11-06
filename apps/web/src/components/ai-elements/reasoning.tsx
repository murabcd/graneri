import { Brain } from "lucide-react";
import * as React from "react";
import { ToolRowBase } from "@/components/ai-elements/tools/tool-row-base";
import { formatElapsedTime } from "@/components/ai-elements/utils/tool-display";
import { MarkdownStream } from "@/components/chat/markdown-stream";

// Live summaries open with a bold title line that the row label already covers.
const LEADING_SUMMARY_TITLE_PATTERN = /^\*\*[^*\n]+\*\*\s*/;

// Thinking is open while it streams and collapses when it finishes. Its time
// is measured while the reader watches it; a summary that was never seen live
// reads plain "Thought".
export function Reasoning({
	isStreaming,
	text,
}: {
	isStreaming: boolean;
	text: string;
}) {
	const trimmedText = text.trim();
	const [isExpanded, setIsExpanded] = React.useState(isStreaming);
	const startedAtRef = React.useRef<number | null>(
		isStreaming ? Date.now() : null,
	);
	const [elapsedMs, setElapsedMs] = React.useState<number | null>(null);

	React.useEffect(() => {
		setIsExpanded(isStreaming);
		if (isStreaming) {
			startedAtRef.current ??= Date.now();
			return;
		}
		const startedAt = startedAtRef.current;
		if (startedAt !== null) {
			setElapsedMs(Date.now() - startedAt);
			startedAtRef.current = null;
		}
	}, [isStreaming]);

	if (!trimmedText && !isStreaming) {
		return null;
	}

	const displayText = isStreaming
		? trimmedText.replace(LEADING_SUMMARY_TITLE_PATTERN, "")
		: trimmedText;

	return (
		<ToolRowBase
			icon={<Brain className="size-full shrink-0 text-muted-foreground" />}
			shimmerLabel="Thinking"
			completeLabel={
				elapsedMs === null
					? "Thought"
					: `Thought for ${formatElapsedTime(elapsedMs)}`
			}
			isAnimating={isStreaming}
			expandable={Boolean(trimmedText)}
			expanded={isExpanded}
			onToggleExpand={() => setIsExpanded((expanded) => !expanded)}
			hideChevronUntilHover
		>
			<div className="max-h-[175px] overflow-y-auto">
				<MarkdownStream
					className="text-sm text-muted-foreground"
					isAnimating={isStreaming}
					mode={isStreaming ? "streaming" : "static"}
				>
					{displayText}
				</MarkdownStream>
			</div>
		</ToolRowBase>
	);
}
