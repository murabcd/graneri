import { openai } from "@ai-sdk/openai";
import { generateImage } from "ai";
import { z } from "zod";
import { defineAiTool } from "./ai-tool-definition.mjs";
import {
	ARTIFACT_TOOL_NAMESPACE,
	artifactSourceSchema,
} from "./artifact-authoring-contract.mjs";
import { toolUiMetadata } from "./tool-ui-metadata.mjs";

const TIMESTAMP_SEPARATOR_PATTERN = /[:.]/g;

const IMAGE_GENERATION_MODEL_ID = "gpt-image-2";
const GENERATED_IMAGE_MEDIA_TYPE = "image/png";
const MAX_SOURCE_IMAGE_BYTES = 25 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const detectRasterImageMediaType = (bytes) => {
	if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
		return "image/png";
	}
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return "image/jpeg";
	}
	const gifSignature = String.fromCharCode(...bytes.slice(0, 6));
	if (gifSignature === "GIF87a" || gifSignature === "GIF89a") {
		return "image/gif";
	}
	if (
		String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
		String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
	) {
		return "image/webp";
	}
	return null;
};

const readBoundedResponse = async (response) => {
	if (!response.body) {
		throw new Error("The source image response did not contain a body.");
	}
	const reader = response.body.getReader();
	const chunks = [];
	let totalBytes = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		totalBytes += value.byteLength;
		if (totalBytes > MAX_SOURCE_IMAGE_BYTES) {
			await reader.cancel();
			throw new Error("The source image exceeds the 25 MiB limit.");
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
};

const createGeneratedImageFilename = () =>
	`generated-image-${new Date().toISOString().replace(TIMESTAMP_SEPARATOR_PATTERN, "-")}.png`;

const toBlobPart = (bytes) =>
	bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

export const createConvexGeneratedImageUploader =
	({ chatAttachmentsApi, client }) =>
	async (image) => {
		const uploadUrl = await client.mutation(
			chatAttachmentsApi.generateUploadUrl,
		);
		const uploadResponse = await fetch(uploadUrl, {
			method: "POST",
			headers: { "Content-Type": GENERATED_IMAGE_MEDIA_TYPE },
			body: new Blob([toBlobPart(image)], {
				type: GENERATED_IMAGE_MEDIA_TYPE,
			}),
		});

		if (!uploadResponse.ok) {
			throw new Error("Generated image upload failed.");
		}

		const result = await uploadResponse.json();
		if (!result.storageId) {
			throw new Error("Generated image upload did not return a storage id.");
		}

		const url = await client.mutation(chatAttachmentsApi.getUrl, {
			storageId: result.storageId,
		});

		if (!url) {
			throw new Error("Generated image upload did not return a file URL.");
		}

		return {
			filename: createGeneratedImageFilename(),
			mediaType: GENERATED_IMAGE_MEDIA_TYPE,
			providerMetadata: {
				graneri: {
					generatedBy: "ai",
					storageId: result.storageId,
				},
			},
			sizeBytes: image.byteLength,
			url,
		};
	};

export const createConvexSourceImageResolver =
	({ chatAttachmentsApi, chatId, client, workspaceId }) =>
	async (source, { abortSignal } = {}) => {
		const url = await client.mutation(chatAttachmentsApi.getOwnedUrl, {
			workspaceId,
			chatId,
			storageId: source.storageId,
		});
		if (!url) {
			throw new Error("The source image is not available in this chat.");
		}
		return await downloadSourceImage({ abortSignal, source, url });
	};

export const downloadSourceImage = async ({ abortSignal, source, url }) => {
	if (!source.mediaType.startsWith("image/")) {
		throw new Error("The selected source is not an image.");
	}
	const response = await fetch(url, { signal: abortSignal });
	if (!response.ok) {
		throw new Error("The source image could not be downloaded.");
	}
	const responseMediaType = response.headers
		.get("Content-Type")
		?.split(";", 1)[0]
		?.trim();
	if (
		responseMediaType &&
		responseMediaType !== "application/octet-stream" &&
		responseMediaType !== source.mediaType
	) {
		throw new Error("The source image media type does not match its metadata.");
	}
	const declaredSize = Number(response.headers.get("Content-Length"));
	if (Number.isFinite(declaredSize) && declaredSize > MAX_SOURCE_IMAGE_BYTES) {
		throw new Error("The source image exceeds the 25 MiB limit.");
	}
	const bytes = await readBoundedResponse(response);
	const detectedMediaType = detectRasterImageMediaType(bytes);
	if (!detectedMediaType || detectedMediaType !== source.mediaType) {
		throw new Error("The source image bytes do not match its metadata.");
	}
	return bytes;
};

const imageSourceSchema = artifactSourceSchema.refine(
	(source) => source.mediaType.startsWith("image/"),
	"Image sources must use an image media type.",
);

const imageGenerationInputSchema = z.discriminatedUnion("operation", [
	z.object({
		operation: z.literal("create"),
		prompt: z.string().min(1).max(20_000),
	}),
	z.object({
		mask: imageSourceSchema.optional(),
		operation: z.literal("edit"),
		prompt: z.string().min(1).max(20_000),
		sources: z.array(imageSourceSchema).min(1).max(4),
	}),
]);

export const parseImageGenerationInput = (value) =>
	imageGenerationInputSchema.parse(value);

export const createImageGenerationTool = ({
	resolveSourceImage,
	uploadGeneratedImage,
}) =>
	defineAiTool({
		name: "generate_image",
		description:
			"Create a new image or edit an existing image only when the user explicitly requests visual generation or modification. Do not use this to inspect, describe, compare, or extract information from images. Edits require exact owned source metadata from the conversation, and every result is saved as a new immutable PNG artifact.",
		inputSchema: imageGenerationInputSchema,
		namespace: ARTIFACT_TOOL_NAMESPACE,
		policy: {
			access: "write",
			approval: "not_required",
			capability: "generate",
			provider: "openai",
		},
		ui: toolUiMetadata.generate_image,
		execute: async (input, { abortSignal } = {}) => {
			const resolveOptions = { abortSignal };
			const prompt =
				input.operation === "create"
					? input.prompt
					: {
							images: await Promise.all(
								input.sources.map((source) =>
									resolveSourceImage(source, resolveOptions),
								),
							),
							text: input.prompt,
							...(input.mask && {
								mask: await resolveSourceImage(input.mask, resolveOptions),
							}),
						};
			const { image } = await generateImage({
				abortSignal,
				model: openai.image(IMAGE_GENERATION_MODEL_ID),
				prompt,
			});
			if (image.mediaType !== GENERATED_IMAGE_MEDIA_TYPE) {
				throw new Error("Image generation returned an unsupported format.");
			}
			if (detectRasterImageMediaType(image.uint8Array) !== image.mediaType) {
				throw new Error("Image generation returned invalid image bytes.");
			}

			// Never start an upload for a cancelled call; once started, the
			// uploader owns completion so a stored blob is never abandoned midway.
			abortSignal?.throwIfAborted();
			return {
				artifacts: [await uploadGeneratedImage(image.uint8Array)],
			};
		},
	}).toAITool();
