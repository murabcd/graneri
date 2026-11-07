import {
	JsonToSseTransformStream,
	UI_MESSAGE_STREAM_HEADERS,
	type UIMessageChunk,
} from "ai";

type UiMessageResponseEvent = "close" | "drain" | "error";

export type UiMessageServerResponse = {
	destroyed: boolean;
	writableEnded: boolean;
	end: () => unknown;
	hasHeader: (name: string) => boolean;
	off: (event: UiMessageResponseEvent, listener: () => void) => unknown;
	once: (event: UiMessageResponseEvent, listener: () => void) => unknown;
	setHeader: (
		name: string,
		value: number | string | readonly string[],
	) => unknown;
	write: (value: Uint8Array) => boolean;
};

const waitForResponseDrain = (response: UiMessageServerResponse) =>
	new Promise<boolean>((resolve) => {
		if (response.destroyed || response.writableEnded) {
			resolve(false);
			return;
		}
		const cleanup = () => {
			response.off("close", handleClose);
			response.off("drain", handleDrain);
			response.off("error", handleClose);
		};
		const handleClose = () => {
			cleanup();
			resolve(false);
		};
		const handleDrain = () => {
			cleanup();
			resolve(true);
		};

		response.once("close", handleClose);
		response.once("drain", handleDrain);
		response.once("error", handleClose);
	});

const applyUiMessageStreamHeaders = (response: UiMessageServerResponse) => {
	for (const [name, value] of Object.entries(UI_MESSAGE_STREAM_HEADERS)) {
		if (!response.hasHeader(name)) {
			response.setHeader(name, value);
		}
	}
};

export const pipeUiMessageStreamToServerResponse = ({
	response,
	stream,
}: {
	response: UiMessageServerResponse;
	stream: ReadableStream<UIMessageChunk>;
}) => {
	applyUiMessageStreamHeaders(response);
	const byteStream = stream
		.pipeThrough(new JsonToSseTransformStream())
		.pipeThrough(new TextEncoderStream());
	const reader = byteStream.getReader();
	const isResponseOpen = () => !response.destroyed && !response.writableEnded;
	const cancelUpstream = () => {
		void reader.cancel("HTTP response closed").catch(() => undefined);
	};
	response.once("close", cancelUpstream);
	response.once("error", cancelUpstream);

	return (async () => {
		let upstreamDone = false;
		try {
			while (isResponseOpen()) {
				const { done, value } = await reader.read();
				if (done) {
					upstreamDone = true;
					break;
				}
				if (
					!isResponseOpen() ||
					(!response.write(value) && !(await waitForResponseDrain(response)))
				) {
					break;
				}
			}
		} finally {
			response.off("close", cancelUpstream);
			response.off("error", cancelUpstream);
			// Every early exit releases the upstream producer, whether the
			// response closed, errored, or was destroyed mid-write.
			if (!upstreamDone) {
				cancelUpstream();
			}
			if (isResponseOpen()) {
				response.end();
			}
		}
	})().catch(() => undefined);
};
