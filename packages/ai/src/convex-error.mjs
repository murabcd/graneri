const CONVEX_ERROR_MESSAGE_DATA_PATTERN =
	/(?:Uncaught\s+)?ConvexError:\s*(\{.*?\})(?:\s+at|$)/su;

const parseConvexErrorData = (value) => {
	if (!value) {
		return null;
	}
	if (typeof value === "object" && !Array.isArray(value)) {
		return value;
	}
	if (typeof value !== "string") {
		return null;
	}

	try {
		const parsed = JSON.parse(value);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? parsed
			: null;
	} catch {
		return null;
	}
};

export const getConvexErrorData = (error) => {
	if (!error || typeof error !== "object") {
		return null;
	}

	const directData = parseConvexErrorData(error.data);
	if (directData) {
		return directData;
	}

	const message = typeof error.message === "string" ? error.message : "";
	const match = message.match(CONVEX_ERROR_MESSAGE_DATA_PATTERN);
	return match ? parseConvexErrorData(match[1]) : null;
};

export const isConvexErrorCode = (error, code) =>
	getConvexErrorData(error)?.code === code;

// The run finished, failed, or moved to another generation between the steer
// preflight, claim, or acceptance.
export const isRunNoLongerSteerable = (error) =>
	isConvexErrorCode(error, "INVALID_ASSISTANT_RUN_TRANSITION") ||
	isConvexErrorCode(error, "ASSISTANT_RUN_NOT_ACTIVE");

export const getConvexRetryAfterSeconds = (error) => {
	const retryAfterMs = getConvexErrorData(error)?.retryAfterMs;
	return typeof retryAfterMs === "number" && retryAfterMs > 0
		? Math.max(1, Math.ceil(retryAfterMs / 1000))
		: 1;
};
