import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useChatDraftId } from "../src/hooks/use-chat-draft-id";
import { useComposerDraft } from "../src/hooks/use-composer-draft";
import { getChatComposerDraftScope } from "../src/lib/composer-draft";

const useDraft = () => {
	const [id, setId] = useChatDraftId();
	const draft = useComposerDraft(
		getChatComposerDraftScope({ workspaceId: "workspace", chatId: id }),
	);
	return { id, setId, draft };
};

beforeEach(() => {
	sessionStorage.clear();
	localStorage.clear();
});
afterEach(cleanup);

it("reopens the unsaved draft after reload and gives an explicitly new chat its own draft", () => {
	const first = renderHook(useDraft);
	const firstId = first.result.current.id;
	act(() => first.result.current.draft.setText("Unsent draft"));
	first.unmount();
	const reopened = renderHook(useDraft);
	expect(reopened.result.current.id).toBe(firstId);
	expect(reopened.result.current.draft.text).toBe("Unsent draft");
	const nextId = crypto.randomUUID();
	act(() => reopened.result.current.setId(nextId));
	expect(reopened.result.current.draft.text).toBe("");
	reopened.unmount();
	const next = renderHook(useDraft);
	expect(next.result.current.id).toBe(nextId);
	expect(next.result.current.draft.text).toBe("");
});

it("flushes a keystroke on pagehide before the draft debounce fires", () => {
	const first = renderHook(useDraft);
	act(() => first.result.current.draft.setText("Last keystroke"));
	fireEvent(window, new Event("pagehide"));
	const restored = renderHook(useDraft);
	expect(restored.result.current.draft.text).toBe("Last keystroke");
});

it("preserves each scope's pending draft before switching chats", () => {
	const draft = renderHook(({ scope }) => useComposerDraft(scope), {
		initialProps: { scope: "chat-a" },
	});
	act(() => draft.result.current.setText("A typed just before navigation"));
	draft.rerender({ scope: "chat-b" });
	expect(draft.result.current.text).toBe("");
	act(() => draft.result.current.setText("B typed just before navigation"));
	draft.rerender({ scope: "chat-a" });
	expect(draft.result.current.text).toBe("A typed just before navigation");
	draft.rerender({ scope: "chat-b" });
	expect(draft.result.current.text).toBe("B typed just before navigation");
});

it("does not restore a consumed draft when its scope changes", () => {
	const draft = renderHook(({ scope }) => useComposerDraft(scope), {
		initialProps: { scope: "chat-a" },
	});
	act(() => draft.result.current.setText("Submitted draft"));
	act(() => {
		draft.result.current.claimSnapshot(draft.result.current.getSnapshot());
	});
	draft.rerender({ scope: "chat-b" });
	draft.rerender({ scope: "chat-a" });
	expect(draft.result.current.text).toBe("");
});
