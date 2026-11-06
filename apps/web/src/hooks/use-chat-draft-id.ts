import * as React from "react";
import { z } from "zod";

const DRAFT_ID_KEY = "graneri:chat-draft-id";
const draftIdSchema = z.uuid();

const readDraftId = () => {
	try {
		const saved = draftIdSchema.safeParse(sessionStorage.getItem(DRAFT_ID_KEY));
		if (saved.success) return saved.data;
	} catch {
		// An unavailable browser store must not prevent starting a chat.
	}
	return crypto.randomUUID();
};

/** Keep the unsaved chat's draft address through reloads, separately per tab. */
export const useChatDraftId = () => {
	const [draftId, setDraftId] = React.useState(readDraftId);
	React.useLayoutEffect(() => {
		try {
			sessionStorage.setItem(DRAFT_ID_KEY, draftId);
		} catch {
			// Chat remains usable when browser storage is unavailable.
		}
	}, [draftId]);
	return [draftId, setDraftId] as const;
};
