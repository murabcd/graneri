import { act, renderHook } from "@testing-library/react";
import type { UIMessage } from "ai";
import * as React from "react";
import { expect, it } from "vitest";
import { useChatInteractionSession } from "../src/hooks/use-chat-interaction-session";

const createMessage = (id: string): UIMessage => ({
	id,
	role: "user",
	parts: [{ type: "text", text: id }],
});

const useTestSession = (chatId = "chat-1") => {
	const [messages, setMessages] = React.useState<UIMessage[]>([
		createMessage("persisted"),
	]);
	return {
		messages,
		...useChatInteractionSession({ chatId, setMessages }),
	};
};

it("keeps preparation pending until every prepared operation finishes", async () => {
	const { result } = renderHook(useTestSession);
	let finishFirst = () => undefined;
	let finishSecond = () => undefined;
	const firstOperation = new Promise<void>((resolve) => {
		finishFirst = resolve;
	});
	const secondOperation = new Promise<void>((resolve) => {
		finishSecond = resolve;
	});
	let firstRequest: Promise<void> | undefined;
	let secondRequest: Promise<void> | undefined;

	act(() => {
		firstRequest = result.current.runPreparedRequest(() => firstOperation);
		secondRequest = result.current.runPreparedRequest(() => secondOperation);
	});
	expect(result.current.isPreparingRequest).toBe(true);

	await act(async () => {
		finishFirst();
		await firstRequest;
	});
	expect(result.current.isPreparingRequest).toBe(true);

	await act(async () => {
		finishSecond();
		await secondRequest;
	});
	expect(result.current.isPreparingRequest).toBe(false);
});

it("releases preparation state when a prepared operation rejects", async () => {
	const { result } = renderHook(useTestSession);
	const failure = new Error("request failed");

	await act(async () => {
		await expect(
			result.current.runPreparedRequest(async () => {
				throw failure;
			}),
		).rejects.toBe(failure);
	});

	expect(result.current.isPreparingRequest).toBe(false);
});

it("commits, rolls back, and branches optimistic messages atomically", () => {
	const { result } = renderHook(useTestSession);

	act(() => {
		result.current.commitOptimisticMessage({
			message: createMessage("optimistic-1"),
		});
		result.current.commitOptimisticMessage({
			message: createMessage("optimistic-2"),
		});
	});
	expect(result.current.messages.map((message) => message.id)).toEqual([
		"persisted",
		"optimistic-1",
		"optimistic-2",
	]);
	expect(
		result.current.localOptimisticMessages.map((message) => message.id),
	).toEqual(["optimistic-1", "optimistic-2"]);

	act(() => result.current.rollbackOptimisticMessage("optimistic-2"));
	expect(result.current.messages.map((message) => message.id)).toEqual([
		"persisted",
		"optimistic-1",
	]);

	act(() => result.current.branchMessagesFrom({ messageId: "optimistic-1" }));
	expect(result.current.messages.map((message) => message.id)).toEqual([
		"persisted",
	]);
	expect(result.current.localOptimisticMessages).toEqual([]);
});

it("exposes only optimistic messages belonging to the selected chat", () => {
	const { result, rerender } = renderHook(
		({ chatId }) => useTestSession(chatId),
		{ initialProps: { chatId: "first" } },
	);
	act(() =>
		result.current.commitOptimisticMessage({
			message: createMessage("first-send"),
		}),
	);
	expect(result.current.latestSentMessageId).toBe("first-send");
	rerender({ chatId: "second" });
	expect(result.current.localOptimisticMessages).toEqual([]);
	expect(result.current.latestSentMessageId).toBeNull();
});

it("canceling preparation releases its lease without affecting a subsequent request", async () => {
	const { result } = renderHook(useTestSession);
	let finishOld!: () => void;
	let finishNew!: () => void;
	let oldSignal!: AbortSignal;
	let newSignal!: AbortSignal;
	let oldRequest!: Promise<void>;
	let newRequest!: Promise<void>;
	act(() => {
		oldRequest = result.current.runPreparedRequest((signal) => {
			oldSignal = signal;
			return new Promise<void>((resolve) => {
				finishOld = resolve;
			});
		});
	});
	act(() => result.current.cancelPreparedRequests());
	expect(oldSignal.aborted).toBe(true);
	expect(result.current.isPreparingRequest).toBe(false);
	act(() => {
		newRequest = result.current.runPreparedRequest((signal) => {
			newSignal = signal;
			return new Promise<void>((resolve) => {
				finishNew = resolve;
			});
		});
	});
	await act(async () => {
		finishOld();
		await oldRequest;
	});
	expect(newSignal.aborted).toBe(false);
	expect(result.current.isPreparingRequest).toBe(true);
	await act(async () => {
		finishNew();
		await newRequest;
	});
	expect(result.current.isPreparingRequest).toBe(false);
});
