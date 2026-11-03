export type ActiveStreamPartsDiff =
	| { kind: "unchanged" }
	| { kind: "replace" }
	| { kind: "append"; index: number; delta: string };

export declare const getAppendableActiveStreamPartIndex: (
	parts: readonly unknown[],
) => number | undefined;

export declare const diffActiveStreamParts: (
	previous: readonly unknown[] | null,
	next: readonly unknown[],
) => ActiveStreamPartsDiff;

export declare const applyActiveStreamPartsTextAppend: (
	parts: readonly unknown[],
	index: number,
	text: string,
) => unknown[];
