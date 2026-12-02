import { createHighlightsPlugin } from "@pierre/words/highlights";
import { Markdown, type MarkdownProps } from "@pierre/words/react";
import { cn } from "cn";
import graneriDarkCodeTheme from "@/assets/graneri-dark-code-theme.json";
import graneriLightCodeTheme from "@/assets/graneri-light-code-theme.json";
import {
	markdownCodeComponents,
	useMarkdownCodeControls,
} from "@/components/chat/markdown-code-controls";
import { useChatTextPresentation } from "@/hooks/use-chat-text-presentation";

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
	const onClickCapture = useMarkdownCodeControls();

	return (
		<fieldset disabled={active} className="min-w-0" role="presentation">
			<Markdown
				animated={active ? animation : false}
				className={cn("graneri-markdown", className)}
				components={markdownCodeComponents}
				controls={controls}
				isAnimating={active}
				lineNumbers={false}
				mode={presentation.isPending ? "streaming" : mode}
				onClickCapture={onClickCapture}
				plugins={plugins}
			>
				{presentation.text}
			</Markdown>
		</fieldset>
	);
}
