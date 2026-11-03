import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComposerMentionPickerSurface } from "@/components/composer-mention-picker-surface";

describe("ComposerMentionPickerSurface", () => {
	afterEach(() => {
		cleanup();
	});

	it("preserves editor focus when the picker handles pointer input", () => {
		const onPointerDown = vi.fn();

		render(
			<div onPointerDown={onPointerDown}>
				<ComposerMentionPickerSurface
					ariaLabel="Recipe suggestions"
					open
					position={{ left: 12, top: 208, width: 776 }}
				>
					<div>Recipes</div>
				</ComposerMentionPickerSurface>
			</div>,
		);

		const picker = screen.getByRole("listbox", {
			name: "Recipe suggestions",
		});
		expect(fireEvent.pointerDown(picker)).toBe(false);
		expect(onPointerDown).not.toHaveBeenCalled();
	});

	it("does not render without an open measured position", () => {
		const { rerender } = render(
			<ComposerMentionPickerSurface
				ariaLabel="Mention suggestions"
				open={false}
				position={{ left: 12, top: 208, width: 776 }}
			>
				<div>Plugins</div>
			</ComposerMentionPickerSurface>,
		);

		expect(
			screen.queryByRole("listbox", { name: "Mention suggestions" }),
		).toBeNull();

		rerender(
			<ComposerMentionPickerSurface
				ariaLabel="Mention suggestions"
				open
				position={null}
			>
				<div>Plugins</div>
			</ComposerMentionPickerSurface>,
		);
		expect(
			screen.queryByRole("listbox", { name: "Mention suggestions" }),
		).toBeNull();
	});
});
