import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { sendHostedRouteError } from "../server/hosted-route-response";

const capture = (error: unknown) => {
	const sent: { body?: string; status?: number } = {};
	const response = {
		statusCode: 0,
		setHeader: () => undefined,
		end(body: string) {
			sent.body = body;
			sent.status = this.statusCode;
		},
	};
	sendHostedRouteError({
		error,
		request: {
			method: "POST",
			url: "/api/chat",
			headers: {},
		} as IncomingMessage,
		response,
		startedAt: Date.now(),
	});
	return { status: sent.status, body: JSON.parse(sent.body ?? "{}") };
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
