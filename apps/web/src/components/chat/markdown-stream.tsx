import { createHighlightsPlugin } from "@pierre/words/highlights";
import { Markdown, type MarkdownProps } from "@pierre/words/react";
import { cn } from "cn";
import { useMarkdownCodeControls } from "@/components/chat/markdown-code-controls";
import { useChatTextPresentation } from "@/hooks/use-chat-text-presentation";
import {
	graneriDarkCodeTheme,
	graneriLightCodeTheme,
} from "@/lib/graneri-code-themes";

const plugins = {
	code: createHighlightsPlugin({
		themes: { light: graneriLightCodeTheme, dark: graneriDarkCodeTheme },
		defaultColor: "light-dark()",
	}),
};
const animation = { animation: "fadeIn", duration: 180 } as const;
const controls = { code: { copy: true, download: false } };

export type MarkdownStreamProps = Pick<
	MarkdownProps,
	"className" | "isAnimating" | "mode"
> & {
	children: string;
};

export function MarkdownStream({
	children,
	className,
	isAnimating = false,
	mode,
}: MarkdownStreamProps) {
	const presentation = useChatTextPresentation(children, isAnimating);
	const active = isAnimating || presentation.isPending;
	const { containerRef, components, onClickCapture } =
		useMarkdownCodeControls(active);

	return (
		<div ref={containerRef}>
			<Markdown
				animated={active ? animation : false}
				className={cn("graneri-markdown", className)}
				components={components}
				controls={controls}
				isAnimating={active}
				lineNumbers={false}
				mode={presentation.isPending ? "streaming" : mode}
				onClickCapture={onClickCapture}
				plugins={plugins}
			>
				{presentation.text}
			</Markdown>
		</div>
	);
}
