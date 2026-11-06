import { hostedChatResponseHeaders } from "@workspace/ai/hosted-chat-response-headers";

const TRAILING_SLASH_PATTERN = /\/$/;

export const readJsonBody = async (request) => {
	const chunks = [];

	for await (const chunk of request) {
		chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
	}

	const rawBody = Buffer.concat(chunks).toString("utf8");

	if (!rawBody) {
		return {};
	}

	return JSON.parse(rawBody);
};

export const readBinaryBody = async (request, { maxBytes }) => {
	const chunks = [];
	let byteLength = 0;

	for await (const chunk of request) {
		const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
		byteLength += buffer.byteLength;

		if (byteLength > maxBytes) {
			throw new Error("Request body is too large.");
		}

		chunks.push(buffer);
	}

	return Buffer.concat(chunks, byteLength);
};

export const sendJson = (response, statusCode, payload, headers = null) => {
	response.statusCode = statusCode;
	response.setHeader("Content-Type", "application/json");
	for (const [header, value] of Object.entries(headers ?? {})) {
		response.setHeader(header, value);
	}
	response.end(JSON.stringify(payload));
};

export const getRequestOrigin = (request) => {
	const originHeader = request.headers.origin;
	if (typeof originHeader === "string" && originHeader.length > 0) {
		return originHeader.replace(TRAILING_SLASH_PATTERN, "");
	}

	const refererHeader = request.headers.referer;
	if (typeof refererHeader !== "string" || refererHeader.length === 0) {
		return null;
	}

	try {
		return new URL(refererHeader).origin;
	} catch {
		return null;
	}
};

export const getAllowedLocalAppOrigins = (allowedOrigins) =>
	new Set(
		allowedOrigins
			.map((origin) => (typeof origin === "string" ? origin.trim() : ""))
			.filter(Boolean)
			.map((origin) => origin.replace(TRAILING_SLASH_PATTERN, "")),
	);

export const isAuthorizedLocalAppRequest = (request, allowedOrigins) => {
	const origins = getAllowedLocalAppOrigins(allowedOrigins);
	if (origins.size === 0) {
		return false;
	}

	const requestOrigin = getRequestOrigin(request);
	return requestOrigin !== null && origins.has(requestOrigin);
};

export const setCorsHeadersForLocalAppRequest = (
	request,
	response,
	allowedOrigins,
) => {
	const origins = getAllowedLocalAppOrigins(allowedOrigins);
	const requestOrigin = getRequestOrigin(request);

	if (requestOrigin === null || !origins.has(requestOrigin)) {
		return false;
	}

	response.setHeader("Access-Control-Allow-Origin", requestOrigin);
	response.setHeader("Vary", "Origin");
	response.setHeader("Access-Control-Allow-Credentials", "true");
	response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
	response.setHeader(
		"Access-Control-Allow-Headers",
		request.headers["access-control-request-headers"] ?? "content-type",
	);
	response.setHeader(
		"Access-Control-Expose-Headers",
		hostedChatResponseHeaders.join(", "),
	);
	return true;
};
