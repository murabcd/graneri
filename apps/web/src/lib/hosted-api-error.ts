import { z } from "zod";

// Hosted routes answer failures with `{ "error": string, "errorCode"?: string }`
// (see the server's `sendJson`).
const hostedApiErrorBodySchema = z.object({
	error: z.string().min(1),
	errorCode: z.string().min(1).optional(),
});

export type HostedApiError = {
	errorCode: string | null;
	message: string;
};

// Any other body (empty, or a proxy's HTML error page) carries no error.
const parseHostedApiErrorBody = (body: string) => {
	let payload: unknown;
	try {
		payload = JSON.parse(body);
	} catch {
		return null;
	}
	const parsed = hostedApiErrorBodySchema.safeParse(payload);
	return parsed.success ? parsed.data : null;
};

// Reads a failed hosted response body. A body without a readable error
// becomes `fallback`.
export const readHostedApiError = (
	body: string,
	fallback: string,
): HostedApiError => {
	const parsed = parseHostedApiErrorBody(body);
	return parsed
		? { errorCode: parsed.errorCode ?? null, message: parsed.error }
		: { errorCode: null, message: fallback };
};

// Reads only the error code of a failed hosted response body.
export const readHostedApiErrorCode = (body: string) =>
	parseHostedApiErrorBody(body)?.errorCode ?? null;
