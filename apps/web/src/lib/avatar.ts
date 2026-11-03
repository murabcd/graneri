const WHITESPACE_PATTERN = /\s+/;
const WHITESPACE_RUN_PATTERN = /\s+/g;

type UserAvatarInput = {
	avatar?: string | null;
	name?: string | null;
	email?: string | null;
};

export function getAvatarSrc({ avatar, name, email }: UserAvatarInput) {
	const avatarValue = avatar?.trim();

	if (avatarValue) {
		return avatarValue;
	}

	const seed = (
		email?.trim().toLowerCase() ||
		name?.trim() ||
		"user"
	).replaceAll(WHITESPACE_RUN_PATTERN, "-");

	return `https://avatar.vercel.sh/${encodeURIComponent(seed)}`;
}

export const getAvatarLabel = (name?: string | null) =>
	(name ?? "")
		.split(WHITESPACE_PATTERN)
		.filter(Boolean)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase() ?? "")
		.join("") || "?";
