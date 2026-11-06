import { ShimmerText } from "@/components/ai-elements/shimmer";
import type { ChatReconnectState } from "@/hooks/use-chat-reply-delivery";

export function ChatReconnectMarker({
	state,
}: {
	state: NonNullable<ChatReconnectState>;
}) {
	const progress = state.kind === "stream" ? state.progress : null;
	const label = !progress
		? "Reconnecting…"
		: progress.reason === "server-busy"
			? "Server is busy, reconnecting "
			: "Reconnecting ";
	return (
		<div
			role="status"
			aria-live="polite"
			aria-atomic="true"
			className="flex min-w-0 cursor-default items-start gap-1 text-sm leading-6 text-muted-foreground/80"
		>
			<span className="min-w-0 whitespace-pre-wrap">
				<ShimmerText
					as="span"
					className="motion-reduce:animate-none!"
					duration={1.2}
				>
					{label}
				</ShimmerText>
				{progress ? (
					<span className="inline-flex items-baseline align-baseline leading-[inherit] text-[inherit] tabular-nums">
						<span className="inline-grid overflow-hidden align-baseline">
							<span
								key={progress.attempt}
								className="animate-in slide-in-from-bottom-1 duration-150 motion-reduce:animate-none"
							>
								{progress.attempt}
							</span>
						</span>
						<span>/{progress.maxAttempts}</span>
					</span>
				) : null}
			</span>
		</div>
	);
}
