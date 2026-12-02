import type { Components } from "@pierre/words/react";
import {
	type MouseEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
} from "react";

// Words hooks emit HTML. Keep the toolbar in that DOM so streaming code stays
// incremental, without a second React tree or scanning every block on updates.
const TRAILING_LINE_BREAK_PATTERN = /\r?\n[\t ]*$/;

const icon = (paths: string) =>
	`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
const codeIcon = icon('<path d="m18 16 4-4-4-4M6 8l-4 4 4 4M14.5 4l-5 16"/>');
const wrapIcon = icon(
	'<path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4m2-2-2 2 2 2M3 18h4"/>',
);
const noWrapIcon = icon('<path d="M17 12H3m8-6 6 6-6 6M21 5v14"/>');
const copyIcon = icon(
	'<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
);
const checkIcon = icon('<path d="m20 6-11 11-5-5"/>');

const createCodeComponents = (active: boolean) =>
	({
		inlineCode: (html) =>
			html.replace("<code ", '<code class="graneri-inline-code" '),
		div: (html) => {
			if (html.startsWith('<div data-markdown="code-header">')) {
				// The label is already escaped by Words. Never interpolate Markdown source.
				const label = html.slice(
					html.indexOf("<span>") + 6,
					html.indexOf("</span>"),
				);
				const disabled =
					active || html.includes(" disabled=") ? " disabled" : "";
				return `<div data-markdown="code-header"><span class="graneri-code-label">${codeIcon}${label === "text" || label === "plaintext" ? "Plain text" : label}</span><span class="graneri-code-actions"><button type="button" data-graneri-code-action="wrap" aria-label="Disable word wrap" title="Disable word wrap" aria-pressed="true"${disabled}>${wrapIcon}</button><button type="button" data-graneri-code-action="copy" aria-label="Copy code" title="Copy code"${disabled}>${copyIcon}</button></span></div>`;
			}
			if (html.startsWith('<div data-markdown="code-block"')) {
				return html.replace(
					"<div ",
					'<div class="graneri-code-block" data-code-wrap="true" ',
				);
			}
			return html;
		},
	}) satisfies Components;

const setButtonLabel = (button: HTMLButtonElement, label: string) => {
	button.setAttribute("aria-label", label);
	button.title = label;
};

export function useMarkdownCodeControls(active: boolean) {
	const containerRef = useRef<HTMLDivElement>(null);
	const components = useMemo(() => createCodeComponents(active), [active]);
	// Hooks disable new fences. Only a stream transition updates existing controls.
	useLayoutEffect(() => {
		for (const button of containerRef.current?.querySelectorAll<HTMLButtonElement>(
			"button[data-graneri-code-action]",
		) ?? []) {
			button.disabled =
				active || button.closest('[data-incomplete="true"]') !== null;
		}
	}, [active]);
	const copiedTimers = useRef(
		new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>(),
	);
	useEffect(() => {
		const timers = copiedTimers.current;
		return () => {
			for (const timer of timers.values()) clearTimeout(timer);
			timers.clear();
		};
	}, []);

	const onClickCapture = useCallback((event: MouseEvent<HTMLDivElement>) => {
		if (!(event.target instanceof Element)) return;
		const button = event.target.closest<HTMLButtonElement>(
			"button[data-graneri-code-action]",
		);
		if (!button || button.disabled) return;
		const block = button.closest<HTMLElement>(".graneri-code-block");
		if (!block || !event.currentTarget.contains(block)) return;
		if (button.dataset.graneriCodeAction === "wrap") {
			if (!block.style.height) {
				const height = block.getBoundingClientRect().height;
				if (height > 0) block.style.height = `${height}px`;
			}
			const wrapped = block.dataset.codeWrap !== "true";
			block.dataset.codeWrap = String(wrapped);
			button.setAttribute("aria-pressed", String(wrapped));
			setButtonLabel(
				button,
				wrapped ? "Disable word wrap" : "Enable word wrap",
			);
			button.innerHTML = wrapped ? wrapIcon : noWrapIcon;
			return;
		}
		const code =
			block
				.querySelector("pre code")
				?.textContent?.replace(TRAILING_LINE_BREAK_PATTERN, "") ?? "";
		void navigator.clipboard
			.writeText(code)
			.then(() => {
				if (!button.isConnected) return;
				const timers = copiedTimers.current;
				clearTimeout(timers.get(button));
				setButtonLabel(button, "Copied");
				button.innerHTML = checkIcon;
				timers.set(
					button,
					setTimeout(() => {
						setButtonLabel(button, "Copy code");
						button.innerHTML = copyIcon;
						timers.delete(button);
					}, 2000),
				);
			})
			.catch(() => undefined);
	}, []);
	return { containerRef, components, onClickCapture };
}
