import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { sendHostedRouteError } from "../server/hosted-route-response";

// A real response whose body is captured instead of written to a socket.
class CapturedResponse extends ServerResponse {
	body = "";

	override end(chunk?: unknown) {
		if (typeof chunk === "string") {
			this.body = chunk;
		}
		return this;
	}
}

const capture = (error: unknown) => {
	const request = new IncomingMessage(new Socket());
	request.method = "POST";
	request.url = "/api/chat";
	const response = new CapturedResponse(request);
	sendHostedRouteError({ error, request, response, startedAt: Date.now() });
	return { status: response.statusCode, body: JSON.parse(response.body) };
};

describe("sendHostedRouteError", () => {
	it("explains an unreachable upstream service instead of the raw fetch error", () => {
		const error = new TypeError("fetch failed", {
			cause: Object.assign(new Error("read ECONNRESET"), {
				code: "ECONNRESET",
			}),
		});

		expect(capture(error)).toEqual({
			status: 502,
			body: {
				error: "Something went wrong. Please try again.",
				errorCode: "upstream_unreachable",
			},
		});
	});

	it("answers a typed Convex lifecycle failure with its structured error", () => {
		expect(
			capture({
				data: {
					code: "ASSISTANT_RUN_INVARIANT_VIOLATION",
					message: "Chat has multiple active assistant runs.",
				},
			}),
		).toEqual({
			status: 409,
			body: {
				error: "Chat has multiple active assistant runs.",
				errorCode: "ASSISTANT_RUN_INVARIANT_VIOLATION",
			},
		});
	});

	it("never exposes an internal error message", () => {
		expect(capture(new Error("Cannot read properties of undefined"))).toEqual({
			status: 500,
			body: {
				error: "Something went wrong. Please try again.",
				errorCode: "internal_error",
			},
		});
	});
});
