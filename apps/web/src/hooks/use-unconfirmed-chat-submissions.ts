import * as React from "react";
import {
	listUnconfirmedChatIds,
	listUnconfirmedChatSubmissions,
	subscribeUnconfirmedChatSubmissions,
} from "@/lib/unconfirmed-chat-submissions";

const listNone = () => listUnconfirmedChatSubmissions(null);

// The chat's submissions still waiting for an acceptance receipt.
export const useUnconfirmedChatSubmissions = (scope: string | null) =>
	React.useSyncExternalStore(
		subscribeUnconfirmedChatSubmissions,
		() => listUnconfirmedChatSubmissions(scope),
		listNone,
	);

const listNoChatIds = () => listUnconfirmedChatIds(null);

// Chats whose unconfirmed first send has no saved chat yet.
export const useUnconfirmedChatIds = (workspaceId: string | null) =>
	React.useSyncExternalStore(
		subscribeUnconfirmedChatSubmissions,
		() => listUnconfirmedChatIds(workspaceId),
		listNoChatIds,
	);
