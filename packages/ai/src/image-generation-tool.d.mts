import type { Tool } from "ai";
import type { ConvexHttpClient } from "convex/browser";
import type { FunctionReference } from "convex/server";
import type { GenericId } from "convex/values";
import type { ArtifactSource } from "./artifact-authoring-contract.mjs";

export type ChatAttachmentsApi = {
	generateUploadUrl: FunctionReference<
		"mutation",
		"public",
		Record<string, never>,
		string
	>;
	getUrl: FunctionReference<
		"mutation",
		"public",
		{ storageId: GenericId<"_storage"> },
		string | null
	>;
	getOwnedUrl: FunctionReference<
		"mutation",
		"public",
		{
			workspaceId: GenericId<"workspaces">;
			chatId: string;
			storageId: GenericId<"_storage">;
		},
		string | null
	>;
};

type ResolveSourceImage = (
	source: ArtifactSource,
	options?: { abortSignal?: AbortSignal },
) => Promise<Uint8Array>;

type ConvexGeneratedImageUploaderArgs = {
	chatAttachmentsApi: ChatAttachmentsApi;
	client: ConvexHttpClient;
};

type GeneratedImageArtifact = {
	filename: string;
	mediaType: string;
	providerMetadata: {
		graneri: {
			generatedBy: "ai";
			storageId: string;
		};
	};
	sizeBytes: number;
	url: string;
};

export declare const createConvexGeneratedImageUploader: (
	args: ConvexGeneratedImageUploaderArgs,
) => (image: Uint8Array) => Promise<GeneratedImageArtifact>;

export declare const createConvexSourceImageResolver: (args: {
	chatAttachmentsApi: ChatAttachmentsApi;
	chatId: string;
	client: ConvexHttpClient;
	workspaceId: GenericId<"workspaces">;
}) => ResolveSourceImage;

export declare const downloadSourceImage: (args: {
	abortSignal?: AbortSignal;
	source: ArtifactSource;
	url: string;
}) => Promise<Uint8Array>;

export declare const parseImageGenerationInput: (value: unknown) =>
	| { operation: "create"; prompt: string }
	| {
			operation: "edit";
			prompt: string;
			sources: ArtifactSource[];
			mask?: ArtifactSource;
	  };

export declare const createImageGenerationTool: (args: {
	resolveSourceImage: ResolveSourceImage;
	uploadGeneratedImage: (image: Uint8Array) => Promise<GeneratedImageArtifact>;
}) => Tool;
