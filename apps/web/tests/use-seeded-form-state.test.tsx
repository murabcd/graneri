import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	useSeededDraftCollection,
	useSeededFormState,
} from "../src/hooks/use-seeded-form-state";

type Form = { name: string; tags: string[] };

describe("useSeededFormState", () => {
	it("follows server updates while pristine and keeps unsaved edits", () => {
		const { result, rerender } = renderHook(
			({ baseline }: { baseline: Form }) =>
				useSeededFormState({ identity: "a", baseline }),
			{ initialProps: { baseline: { name: "Alpha", tags: [] } } },
		);

		rerender({ baseline: { name: "Alpha 2", tags: [] } });
		expect(result.current.form.name).toBe("Alpha 2");
		expect(result.current.isDirty).toBe(false);

		act(() => result.current.setForm((form) => ({ ...form, name: "Mine" })));
		// Unrelated live update (fresh object, new value) must not wipe the edit.
		rerender({ baseline: { name: "Alpha 3", tags: ["x"] } });
		expect(result.current.form.name).toBe("Mine");
		expect(result.current.isDirty).toBe(true);

		act(() => result.current.resetForm());
		expect(result.current.form).toEqual({ name: "Alpha 3", tags: ["x"] });
	});

	it("reseeds unconditionally when the identity changes", () => {
		const { result, rerender } = renderHook(
			({ identity, baseline }: { identity: string; baseline: Form }) =>
				useSeededFormState({ identity, baseline }),
			{ initialProps: { identity: "a", baseline: { name: "A", tags: [] } } },
		);
		act(() => result.current.setForm({ name: "edited", tags: [] }));

		rerender({ identity: "b", baseline: { name: "B", tags: [] } });
		expect(result.current.form.name).toBe("B");
		expect(result.current.isDirty).toBe(false);
	});

	it("does not loop when the baseline is a structurally equal fresh object", () => {
		let renders = 0;
		const { result, rerender } = renderHook(() => {
			renders += 1;
			return useSeededFormState({
				identity: "a",
				baseline: { name: "A", tags: ["t"] },
			});
		});
		rerender();
		expect(result.current.form.name).toBe("A");
		expect(renders).toBeLessThan(5);
	});
});

describe("useSeededDraftCollection", () => {
	it("keeps the selection and drafts across live updates, resets on reopen", () => {
		const first = [
			{ slug: "a", name: "A" },
			{ slug: "b", name: "B" },
		];
		const { result, rerender } = renderHook(
			({
				identity,
				baseline,
			}: {
				identity: string | null;
				baseline: typeof first;
			}) => useSeededDraftCollection({ identity, baseline }),
			{ initialProps: { identity: "open", baseline: first } },
		);
		act(() => result.current.select("b"));
		act(() =>
			result.current.updateDrafts((drafts) =>
				drafts.map((draft) =>
					draft.slug === "b" ? { ...draft, name: "B edited" } : draft,
				),
			),
		);

		rerender({
			identity: "open",
			baseline: [...first, { slug: "c", name: "C" }],
		});
		expect(result.current.activeSlug).toBe("b");
		expect(result.current.drafts.find((d) => d.slug === "b")?.name).toBe(
			"B edited",
		);

		rerender({ identity: null, baseline: first });
		rerender({ identity: "open", baseline: first });
		expect(result.current.activeSlug).toBe("a");
		expect(result.current.drafts).toEqual(first);
	});
});
