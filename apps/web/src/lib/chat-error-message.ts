export const CHAT_GENERIC_ERROR_MESSAGE =
	"Something went wrong. Please try again.";

// Browser network failures, which say nothing useful to a reader.
const TRANSPORT_FAILURE_PATTERN =
	/^(fetch failed|failed to fetch|load failed|network ?error|networkerror.*)$/i;

// What a failed reply shows. The chat transport already turns hosted error
// responses into readable text; network failures and empty messages become
// one generic message.
export const getChatErrorDisplayMessage = (error: Error) => {
	const message = error.message.trim();
	return !message || TRANSPORT_FAILURE_PATTERN.test(message)
		? CHAT_GENERIC_ERROR_MESSAGE
		: message;
};
