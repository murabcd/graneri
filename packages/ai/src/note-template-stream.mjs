const MARKDOWN_HEADING_PREFIX_PATTERN = /^#{1,6}\s+/;
const MARKDOWN_BULLET_PREFIX_PATTERN = /^[*-]\s+/;
const MARKDOWN_ORDERED_LIST_PREFIX_PATTERN = /^\d+\.\s+/;
const MARKDOWN_HEADING_LINE_PATTERN = /^#{1,6}\s+(.+)$/;
const CARRIAGE_RETURN_PATTERN = /\r/g;

const stripMarkdownDecoration = (text) =>
	text
		.trim()
		.replace(MARKDOWN_HEADING_PREFIX_PATTERN, "")
		.replace(MARKDOWN_BULLET_PREFIX_PATTERN, "")
		.replace(MARKDOWN_ORDERED_LIST_PREFIX_PATTERN, "")
		.trim();

const WHITESPACE_PATTERN = /\s+/g;

const normalizeSectionTitle = (title) =>
	title.trim().replace(WHITESPACE_PATTERN, " ").toLocaleLowerCase();

const getTemplateSectionTitles = (template) =>
	template.sections
		.map((section) => section.title?.trim() ?? "")
		.filter(Boolean);

export const parseTemplateStreamToStructuredNote = ({
	text,
	template,
	isFinal,
}) => {
	const normalizedText = text.replace(CARRIAGE_RETURN_PATTERN, "");
	const rawLines = normalizedText.split("\n");
	const lines =
		isFinal || normalizedText.endsWith("\n") ? rawLines : rawLines.slice(0, -1);
	const sectionTitles = getTemplateSectionTitles(template);
	const sections = sectionTitles.map((title) => ({
		title,
		items: [],
	}));
	const overview = [];
	const headingOrder = [];
	const extraHeadings = [];
	let currentTarget = {
		type: "overview",
	};

	for (const rawLine of lines) {
		const line = rawLine.trim();

		if (!line || line === "---") {
			continue;
		}

		const headingMatch = line.match(MARKDOWN_HEADING_LINE_PATTERN);
		if (headingMatch) {
			const headingTitle = stripMarkdownDecoration(headingMatch[1]);
			const sectionIndex = headingOrder.length;

			if (sectionIndex >= sections.length) {
				extraHeadings.push(headingTitle);
				currentTarget = {
					type: "ignore",
				};
				continue;
			}

			sections[sectionIndex] = {
				...sections[sectionIndex],
				title: headingTitle,
			};
			headingOrder.push(headingTitle);
			currentTarget = {
				type: "section",
				index: sectionIndex,
			};
			continue;
		}

		const itemText = stripMarkdownDecoration(line);
		if (!itemText) {
			continue;
		}

		if (currentTarget.type === "section") {
			sections[currentTarget.index]?.items.push(itemText);
			continue;
		}

		if (currentTarget.type === "overview") {
			overview.push(itemText);
		}
	}

	const missingHeadings = sectionTitles.slice(headingOrder.length);

	return {
		note: {
			overview,
			sections,
		},
		headingOrder,
		missingHeadings,
		extraHeadings,
	};
};

export const validateTemplateStream = ({ template, parsed }) => {
	if (parsed.extraHeadings.length > 0) {
		return `Template rewrite returned extra sections: ${parsed.extraHeadings.join(", ")}.`;
	}

	if (parsed.missingHeadings.length > 0) {
		return `Missing template sections in template rewrite: ${parsed.missingHeadings.join(", ")}.`;
	}

	// Headings map to template sections by position because they may be
	// translated. A heading that names a different template section verbatim
	// is detectably out of order.
	const normalizedTitles = getTemplateSectionTitles(template).map(
		normalizeSectionTitle,
	);
	const isOutOfOrder = parsed.headingOrder.some((heading, index) => {
		const matchedIndex = normalizedTitles.indexOf(
			normalizeSectionTitle(heading),
		);
		return matchedIndex !== -1 && matchedIndex !== index;
	});
	if (isOutOfOrder) {
		return "Template rewrite returned sections out of order.";
	}

	return null;
};
