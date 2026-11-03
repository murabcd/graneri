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

export type ActiveStreamPartsUpdate =
	| { partsTextAppend: { index: number; delta: string } }
	| { partsJson: string };

export declare const createActiveStreamPartsUpdate: (
	previous: readonly unknown[] | null,
	next: readonly unknown[],
) => ActiveStreamPartsUpdate | null;

export declare const applyActiveStreamPartsTextAppend: (
	parts: readonly unknown[],
	index: number,
	text: string,
) => unknown[];
