import type { Infer } from "convex/values";
import { v } from "convex/values";

export const artifactJobOutputSpecValidator = v.object({
	filename: v.string(),
	format: v.union(
		v.literal("docx"),
		v.literal("pdf"),
		v.literal("pptx"),
		v.literal("xlsx"),
	),
	mediaType: v.string(),
});
export type ArtifactJobOutputSpec = Infer<
	typeof artifactJobOutputSpecValidator
>;
