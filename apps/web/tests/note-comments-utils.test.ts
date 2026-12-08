import { describe, expect, it } from "vitest";
import {
	buildCommentTree,
	flattenCommentTree,
} from "@/components/note/note-comments-utils";

type TestComment = {
	_id: string;
	parentCommentId?: string | null;
	body: string;
};

describe("note comments utilities", () => {
	it("builds and flattens comment trees while preserving orphan replies", () => {
		const comments: TestComment[] = [
			{ _id: "root", parentCommentId: null, body: "root" },
			{ _id: "reply", parentCommentId: "root", body: "reply" },
			{ _id: "nested", parentCommentId: "reply", body: "nested" },
			{ _id: "orphan", parentCommentId: "missing", body: "orphan" },
		];

		const flattened = flattenCommentTree(buildCommentTree(comments));

		expect(flattened.map((item) => [item.comment._id, item.depth])).toEqual([
			["root", 0],
			["reply", 1],
			["nested", 2],
			["orphan", 0],
		]);
	});
});
