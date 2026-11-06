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

// Reads a failed hosted response body. Any other body (empty, or a proxy's
// HTML error page) carries no readable text, so it becomes `fallback`.
export const readHostedApiError = (
	body: string,
	fallback: string,
): HostedApiError => {
	let payload: unknown;
	try {
		payload = JSON.parse(body);
	} catch {
		return { errorCode: null, message: fallback };
	}
	const parsed = hostedApiErrorBodySchema.safeParse(payload);
	return parsed.success
		? { errorCode: parsed.data.errorCode ?? null, message: parsed.data.error }
		: { errorCode: null, message: fallback };
};
