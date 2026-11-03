const TRAILING_PERIODS_PATTERN = /\.+$/u;
const CONVEX_ERROR_DATA_PATTERN = /Uncaught ConvexError:\s*(\{.*?\})\s+at/su;

export const withoutTrailingPeriod = (message: string) =>
	message.trimEnd().replace(TRAILING_PERIODS_PATTERN, "");

export const getErrorMessageWithoutTrailingPeriod = (
	error: unknown,
	fallback: string,
) => (error instanceof Error ? withoutTrailingPeriod(error.message) : fallback);

export const getConvexErrorDataMessage = (error: unknown) => {
	if (!(error instanceof Error)) {
		return "";
	}

	const match = error.message.match(CONVEX_ERROR_DATA_PATTERN);
	if (!match?.[1]) {
		return "";
	}

	try {
		const data = JSON.parse(match[1]) as unknown;
		return data &&
			typeof data === "object" &&
			"message" in data &&
			typeof data.message === "string"
			? data.message
			: "";
	} catch {
		return "";
	}
};

export const getConnectionErrorMessage = (error: unknown, fallback: string) => {
	const convexMessage = getConvexErrorDataMessage(error);
	if (convexMessage) {
		return withoutTrailingPeriod(convexMessage);
	}

	return getErrorMessageWithoutTrailingPeriod(error, fallback);
};
