import { buildHostedRoutePath } from "@workspace/ai/hosted-route-catalog";

export const createDesktopRealtimeClientSecret = async ({
	fetchImpl,
	getConvexToken,
	getHostedSiteUrl,
	lang,
	source,
	speaker,
}) => {
	const [baseUrl, convexToken] = await Promise.all([
		getHostedSiteUrl(),
		getConvexToken(),
	]);
	const hostedSiteUrl = new URL(baseUrl);
	const response = await fetchImpl(
		new URL(
			buildHostedRoutePath("realtimeTranscriptionSession"),
			hostedSiteUrl,
		),
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${convexToken}`,
				"Content-Type": "application/json",
				Origin: hostedSiteUrl.origin,
			},
			body: JSON.stringify({
				lang,
				source,
				speaker,
				transport: "websocket",
			}),
		},
	);
	const payload = await response.json().catch(() => ({}));

	if (!response.ok) {
		throw new Error(
			payload?.error || "Failed to create realtime transcription session.",
		);
	}

	const clientSecret = payload?.clientSecret;
	if (!clientSecret || typeof clientSecret !== "string") {
		throw new Error("OpenAI did not return a realtime client secret.");
	}

	return clientSecret;
};
