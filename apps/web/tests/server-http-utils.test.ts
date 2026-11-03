import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { readJsonBody } from "../server/http-utils";

const createRequest = (body: string) =>
	Readable.from(body ? [Buffer.from(body)] : []) as IncomingMessage;

describe("server HTTP utilities", () => {
	it("reads empty and JSON request bodies", async () => {
		await expect(readJsonBody(createRequest(""))).resolves.toEqual({});
		await expect(
			readJsonBody<{ value: string }>(createRequest('{"value":"ok"}')),
		).resolves.toEqual({ value: "ok" });
	});
});
