import { describe, expect, it } from "vitest";
import {
	getConnectionErrorMessage,
	getConvexErrorDataMessage,
} from "@/components/settings/connection-error-message";

describe("connection error messages", () => {
	it("extracts structured Convex error data messages", () => {
		const error = new Error(
			'Uncaught ConvexError: {"message":"Already connected."} at handler',
		);

		expect(getConvexErrorDataMessage(error)).toBe("Already connected.");
		expect(getConnectionErrorMessage(error, "Failed to connect")).toBe(
			"Already connected",
		);
	});

	it("ignores malformed Convex error payloads", () => {
		const error = new Error("Uncaught ConvexError: {bad json} at handler");

		expect(getConvexErrorDataMessage(error)).toBe("");
		expect(getConnectionErrorMessage(error, "Fallback")).toBe(
			"Uncaught ConvexError: {bad json} at handler",
		);
	});
});
