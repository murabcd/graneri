import { z } from "zod";
import {
	type DurableUserMessageInput,
	readDurableUserMessage,
} from "@/lib/chat-queue";

// The single durable owner of submissions whose acceptance receipt has not
// arrived. Each keeps its exact message id and request in the durable queue
// format (no token) from dispatch until the server confirms that id or the
// reader discards it, so a reload cannot lose the input and a retry cannot
// duplicate it.
const STORAGE_PREFIX = "graneri:unconfirmed-chat-submissions:";

const storedSubmissionsSchema = z.array(
	z.object({
		createdAt: z.number(),
		input: z.object({
			filesJson: z.string(),
			messageId: z.string().min(1),
			metadataJson: z.string().optional(),
			requestBodyJson: z.string(),
			text: z.string(),
		}),
	}),
);
type StoredSubmission = z.infer<typeof storedSubmissionsSchema>[number];

export type UnconfirmedChatSubmission = StoredSubmission & {
	message: ReturnType<typeof readDurableUserMessage>;
};

const EMPTY: readonly UnconfirmedChatSubmission[] = [];
const NO_CHAT_IDS: readonly string[] = [];
const cache = new Map<string, readonly UnconfirmedChatSubmission[]>();
const chatIdsByWorkspace = new Map<string, readonly string[]>();
const listeners = new Set<() => void>();

export const getUnconfirmedChatSubmissionScope = ({
	chatId,
	workspaceId,
}: {
	chatId: string;
	workspaceId: string;
}) => `${workspaceId}:${chatId}`;

// The queue's own parsers validate the request, files, and metadata; a record
// that fails them holds nothing that can be sent again and is dropped.
const parseSubmission = ({
	createdAt,
	input,
}: StoredSubmission): UnconfirmedChatSubmission | null => {
	try {
		return { createdAt, input, message: readDurableUserMessage(input) };
	} catch {
		return null;
	}
};

const parseSubmissions = (submissions: readonly StoredSubmission[]) => {
	const parsed = submissions
		.map(parseSubmission)
		.filter((submission) => submission !== null);
	return parsed.length > 0 ? parsed : EMPTY;
};

const read = (scope: string) => {
	const cached = cache.get(scope);
	if (cached) return cached;
	let submissions = EMPTY;
	try {
		const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${scope}`);
		const stored = raw
			? storedSubmissionsSchema.safeParse(JSON.parse(raw))
			: null;
		if (stored?.success) submissions = parseSubmissions(stored.data);
	} catch {
		// Unreadable storage holds nothing to recover.
	}
	cache.set(scope, submissions);
	return submissions;
};

const notify = () => {
	chatIdsByWorkspace.clear();
	for (const listener of listeners) listener();
};

const write = (scope: string, submissions: readonly StoredSubmission[]) => {
	cache.set(scope, parseSubmissions(submissions));
	try {
		const key = `${STORAGE_PREFIX}${scope}`;
		if (submissions.length > 0) {
			window.localStorage.setItem(key, JSON.stringify(submissions));
		} else {
			window.localStorage.removeItem(key);
		}
	} catch {
		// Storage is best-effort; the submission stays recoverable in this tab.
	}
	notify();
};

// Another tab of the same account changed a record: drop the cached copy.
const handleStorage = (event: StorageEvent) => {
	if (event.key === null) {
		cache.clear();
	} else if (event.key.startsWith(STORAGE_PREFIX)) {
		cache.delete(event.key.slice(STORAGE_PREFIX.length));
	} else {
		return;
	}
	notify();
};

export const subscribeUnconfirmedChatSubmissions = (listener: () => void) => {
	if (listeners.size === 0) window.addEventListener("storage", handleStorage);
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) {
			window.removeEventListener("storage", handleStorage);
		}
	};
};

const toStored = ({
	createdAt,
	input,
}: UnconfirmedChatSubmission): StoredSubmission => ({ createdAt, input });

// Saving a submission again keeps its place, so retries keep send order.
export const saveUnconfirmedChatSubmission = (
	scope: string,
	input: DurableUserMessageInput,
) => {
	const stored = read(scope).map(toStored);
	const index = stored.findIndex(
		(submission) => submission.input.messageId === input.messageId,
	);
	const existing = stored[index];
	write(
		scope,
		existing
			? stored.with(index, { createdAt: existing.createdAt, input })
			: [...stored, { createdAt: Date.now(), input }],
	);
};

export const clearUnconfirmedChatSubmission = (
	scope: string,
	messageId: string,
) => {
	const submissions = read(scope);
	if (
		!submissions.some((submission) => submission.input.messageId === messageId)
	)
		return;
	write(
		scope,
		submissions
			.filter((submission) => submission.input.messageId !== messageId)
			.map(toStored),
	);
};

export const listUnconfirmedChatSubmissions = (scope: string | null) =>
	scope ? read(scope) : EMPTY;

// Chats in the workspace holding unconfirmed submissions. A first send that
// was never confirmed has no saved chat yet; its address stays a valid chat.
export const listUnconfirmedChatIds = (workspaceId: string | null) => {
	if (!workspaceId) return NO_CHAT_IDS;
	const cached = chatIdsByWorkspace.get(workspaceId);
	if (cached) return cached;
	const prefix = `${STORAGE_PREFIX}${workspaceId}:`;
	const chatIds: string[] = [];
	try {
		for (let index = 0; index < window.localStorage.length; index += 1) {
			const key = window.localStorage.key(index);
			if (!key?.startsWith(prefix)) continue;
			const chatId = key.slice(prefix.length);
			if (read(`${workspaceId}:${chatId}`).length > 0) chatIds.push(chatId);
		}
	} catch {
		// Unreadable storage holds nothing to recover.
	}
	const result = chatIds.length > 0 ? chatIds : NO_CHAT_IDS;
	chatIdsByWorkspace.set(workspaceId, result);
	return result;
};
