import { z } from "zod";
import {
	type DurableUserMessageInput,
	readDurableUserMessage,
} from "@/lib/chat-queue";
import { logError } from "@/lib/logger";

// The single durable owner of submissions whose acceptance receipt has not
// arrived. Each keeps its exact message id and request in the durable queue
// format (no token) from dispatch until the server confirms that id or the
// reader discards it, so a reload cannot lose the input and a retry cannot
// duplicate it.
const STORAGE_PREFIX = "graneri:unconfirmed-chat-submissions:";

// One stored record. The queue's own parsers validate its request, files,
// and metadata; a record that fails them holds nothing that can be sent
// again.
const unconfirmedChatSubmissionSchema = z
	.object({
		createdAt: z.number(),
		input: z.object({
			filesJson: z.string(),
			messageId: z.string().min(1),
			metadataJson: z.string().optional(),
			requestBodyJson: z.string(),
			text: z.string(),
		}),
	})
	.transform((record, context) => {
		try {
			return { ...record, message: readDurableUserMessage(record.input) };
		} catch (error) {
			context.addIssue({
				code: "custom",
				message: error instanceof Error ? error.message : String(error),
			});
			return z.NEVER;
		}
	});

export type UnconfirmedChatSubmission = z.infer<
	typeof unconfirmedChatSubmissionSchema
>;
type StoredSubmission = Pick<UnconfirmedChatSubmission, "createdAt" | "input">;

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

// Parses one record; a corrupt one is dropped and logged.
const parseSubmission = (record: unknown) => {
	const parsed = unconfirmedChatSubmissionSchema.safeParse(record);
	if (parsed.success) return parsed.data;
	logError({
		event: "client.error",
		error: parsed.error,
		message: "Dropped a corrupt unconfirmed chat submission",
	});
	return null;
};

const read = (scope: string) => {
	const cached = cache.get(scope);
	if (cached) return cached;
	let submissions = EMPTY;
	try {
		const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${scope}`);
		const records = raw
			? z.array(z.unknown()).safeParse(JSON.parse(raw))
			: null;
		if (records?.success) {
			const parsed = records.data
				.map(parseSubmission)
				.filter((submission) => submission !== null);
			if (parsed.length > 0) submissions = parsed;
		}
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

const toStored = ({
	createdAt,
	input,
}: UnconfirmedChatSubmission): StoredSubmission => ({ createdAt, input });

const write = (
	scope: string,
	submissions: readonly UnconfirmedChatSubmission[],
) => {
	cache.set(scope, submissions.length > 0 ? submissions : EMPTY);
	try {
		const key = `${STORAGE_PREFIX}${scope}`;
		if (submissions.length > 0) {
			window.localStorage.setItem(
				key,
				JSON.stringify(submissions.map(toStored)),
			);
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

// Saving a submission again keeps its place, so retries keep send order.
export const saveUnconfirmedChatSubmission = (
	scope: string,
	input: DurableUserMessageInput,
) => {
	const submissions = read(scope);
	const index = submissions.findIndex(
		(submission) => submission.input.messageId === input.messageId,
	);
	const submission = parseSubmission({
		createdAt: submissions[index]?.createdAt ?? Date.now(),
		input,
	});
	if (!submission) return;
	write(
		scope,
		index === -1
			? [...submissions, submission]
			: submissions.with(index, submission),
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
		submissions.filter(
			(submission) => submission.input.messageId !== messageId,
		),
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
