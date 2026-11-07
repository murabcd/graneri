import * as React from "react";

/**
 * Structural equality for plain form values (primitives, arrays, plain
 * objects). Form state is serializable data, so this is all a dirty check needs.
 */
const areFormValuesEqual = (left: unknown, right: unknown): boolean => {
	if (Object.is(left, right)) {
		return true;
	}
	if (Array.isArray(left)) {
		return (
			Array.isArray(right) &&
			left.length === right.length &&
			left.every((value, index) => areFormValuesEqual(value, right[index]))
		);
	}
	if (
		typeof left !== "object" ||
		typeof right !== "object" ||
		left === null ||
		right === null ||
		Array.isArray(right)
	) {
		return false;
	}
	const leftEntries = Object.entries(left);
	const rightEntries = new Map(Object.entries(right));
	return (
		leftEntries.length === rightEntries.size &&
		leftEntries.every(
			([key, value]) =>
				rightEntries.has(key) &&
				areFormValuesEqual(value, rightEntries.get(key)),
		)
	);
};

type SeededFormSnapshot<Form> = {
	identity: string | null;
	baseline: Form;
	form: Form;
};

/**
 * Form state seeded from live server data.
 *
 * - When `identity` changes (another entity, or the dialog reopened) the form
 *   reseeds from `baseline` unconditionally.
 * - When the server `baseline` changes for the same identity, the form follows
 *   it only while pristine; unsaved edits are never overwritten by unrelated
 *   server updates.
 *
 * `baseline` is compared structurally, so callers may derive it freshly from
 * live query results; memoizing it only skips the comparison.
 */
export const useSeededFormState = <Form>({
	identity,
	baseline,
}: {
	identity: string | null;
	baseline: Form;
}) => {
	const [snapshot, setSnapshot] = React.useState<SeededFormSnapshot<Form>>(
		() => ({ identity, baseline, form: baseline }),
	);
	let current = snapshot;

	// Adjust state during render so a stale form never paints for the new entity.
	if (current.identity !== identity) {
		current = { identity, baseline, form: baseline };
		setSnapshot(current);
	} else if (
		current.baseline !== baseline &&
		!areFormValuesEqual(current.baseline, baseline)
	) {
		const isPristine = areFormValuesEqual(current.form, current.baseline);
		current = {
			identity,
			baseline,
			form: isPristine ? baseline : current.form,
		};
		setSnapshot(current);
	}

	const setForm = React.useCallback((next: React.SetStateAction<Form>) => {
		setSnapshot((state) => ({
			...state,
			form:
				typeof next === "function"
					? (next as (form: Form) => Form)(state.form)
					: next,
		}));
	}, []);

	const resetForm = React.useCallback(() => {
		setSnapshot((state) => ({ ...state, form: state.baseline }));
	}, []);

	return {
		form: current.form,
		isDirty: !areFormValuesEqual(current.form, current.baseline),
		resetForm,
		setForm,
	};
};

/**
 * A slug-keyed collection of drafts (templates, recipes) edited in a dialog.
 * Drafts follow {@link useSeededFormState}; the active draft resets to the
 * first draft when `identity` changes and falls back to it when the selected
 * draft disappears.
 */
export const useSeededDraftCollection = <Draft extends { slug: string }>({
	identity,
	baseline,
}: {
	identity: string | null;
	baseline: Draft[];
}) => {
	const {
		form: drafts,
		isDirty,
		resetForm: resetDrafts,
		setForm: updateDrafts,
	} = useSeededFormState({ identity, baseline });
	const [selection, setSelection] = React.useState<{
		identity: string | null;
		slug: string | null;
	}>({ identity, slug: null });
	const selectedSlug = selection.identity === identity ? selection.slug : null;
	if (selection.identity !== identity) {
		setSelection({ identity, slug: null });
	}

	const activeDraft =
		drafts.find((draft) => draft.slug === selectedSlug) ?? drafts[0] ?? null;
	const activeSlug = activeDraft?.slug ?? null;

	const select = React.useCallback(
		(slug: string | null) => {
			setSelection({ identity, slug });
		},
		[identity],
	);

	const updateActiveDraft = React.useCallback(
		(update: (draft: Draft) => Draft) => {
			if (activeSlug === null) {
				return;
			}
			updateDrafts((current) =>
				current.map((draft) =>
					draft.slug === activeSlug ? update(draft) : draft,
				),
			);
		},
		[activeSlug, updateDrafts],
	);

	return {
		activeDraft,
		activeSlug,
		drafts,
		isDirty,
		resetDrafts,
		select,
		updateActiveDraft,
		updateDrafts,
	};
};
