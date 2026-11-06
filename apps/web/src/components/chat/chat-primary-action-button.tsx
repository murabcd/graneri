import { InputGroupButton } from "@workspace/ui/components/input-group";
import { cn } from "cn";
import { ArrowUp, Play, Square } from "lucide-react";
import type * as React from "react";
import type { ChatComposerPrimaryAction } from "./chat-composer-primary-action";

const ACTION_PRESENTATION = {
	stop: { icon: Square, label: "Stop", iconClassName: "size-3.5 fill-current" },
	resume: { icon: Play, label: "Resume", iconClassName: "size-4 fill-current" },
	send: { icon: ArrowUp, label: "Send", iconClassName: "size-4" },
} satisfies Record<
	ChatComposerPrimaryAction,
	{ icon: typeof ArrowUp; label: string; iconClassName: string }
>;

export function ChatPrimaryActionButton({
	action,
	"aria-label": ariaLabel,
	className,
	...props
}: Omit<React.ComponentProps<typeof InputGroupButton>, "children"> & {
	action: ChatComposerPrimaryAction;
}) {
	const { icon: Icon, label, iconClassName } = ACTION_PRESENTATION[action];
	return (
		<InputGroupButton
			aria-label={ariaLabel ?? label}
			className={cn("rounded-full", className)}
			variant="default"
			size="icon-sm"
			{...props}
		>
			<Icon className={iconClassName} />
		</InputGroupButton>
	);
}
