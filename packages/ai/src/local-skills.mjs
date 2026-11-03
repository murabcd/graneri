import { join } from "node:path";
import { parseDocument } from "yaml";
import {
	localSkillMetadataSchema,
	MAX_LOCAL_SKILL_PAGE_ENTRIES,
} from "./local-skill-contract.mjs";

const skillDirectory = ".agents/skills";
const SKILL_FRONTMATTER_PATTERN =
	/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const parseMetadata = (content) => {
	const frontmatter = SKILL_FRONTMATTER_PATTERN.exec(content);
	if (!frontmatter)
		throw new Error("SKILL.md needs YAML frontmatter within its first 8 KB.");
	const document = parseDocument(frontmatter[1]);
	if (document.errors.length > 0)
		throw new Error("SKILL.md contains invalid YAML frontmatter.");
	return localSkillMetadataSchema.parse(document.toJS({ maxAliasCount: 20 }));
};

export const listLocalSkills = async ({ workspace, rootIndex, cursor }) => {
	const { root } = await workspace.resolveExistingPath({ rootIndex });
	let page;
	try {
		page = await workspace.listDirectory({
			rootIndex,
			relativePath: skillDirectory,
			cursor,
			maxEntries: MAX_LOCAL_SKILL_PAGE_ENTRIES,
		});
	} catch (error) {
		if (error.code !== "ENOENT" || error.path === root.path || cursor)
			throw error;
		return {
			skills: [],
			skippedFiles: [],
			nextCursor: null,
			visitedEntries: 0,
			excludedEntries: 0,
		};
	}
	const paths = page.entries
		.filter((entry) => entry.type === "directory")
		.map((entry) => join(skillDirectory, entry.name, "SKILL.md"));
	const reads = await Promise.allSettled(
		paths.map(async (path) => {
			const file = await workspace.readTextFile({
				rootIndex,
				relativePath: path,
				offsetBytes: 0,
				lengthBytes: 8192,
			});
			return { ...parseMetadata(file.content), path };
		}),
	);
	const skills = [],
		skippedFiles = [];
	reads.forEach((read, index) => {
		if (read.status === "fulfilled") skills.push(read.value);
		else
			skippedFiles.push({
				path: paths[index],
				reason: read.reason.message.slice(0, 512),
			});
	});
	return {
		skills,
		skippedFiles,
		nextCursor: page.nextCursor,
		visitedEntries: page.visitedEntries,
		excludedEntries: page.excludedEntries,
	};
};
