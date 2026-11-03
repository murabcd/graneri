import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { artifactAuthoringInputSchema } from "../src/artifact-authoring-contract.mjs";

const outputPath = resolve(
	import.meta.dirname,
	"../../../apps/artifact-worker/src/artifact_operation.schema.json",
);
const serializedSchema = `${JSON.stringify(
	z.toJSONSchema(artifactAuthoringInputSchema, {
		target: "draft-2020-12",
	}),
	null,
	2,
)}\n`;

if (process.argv.includes("--check")) {
	const current = await readFile(outputPath, "utf8").catch(() => "");
	if (current !== serializedSchema) {
		throw new Error(
			`Artifact worker schema is stale. Run: node ${import.meta.filename}`,
		);
	}
} else {
	await writeFile(outputPath, serializedSchema, "utf8");
}
