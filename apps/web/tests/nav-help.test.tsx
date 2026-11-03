import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SidebarProvider } from "@workspace/ui/components/sidebar";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NavHelp } from "@/components/sidebar/nav-help";

const {
	isDesktopRuntimeMock,
	openDesktopExternalUrlMock,
	resolveLatestDesktopDownloadUrlMock,
} = vi.hoisted(() => ({
	isDesktopRuntimeMock: vi.fn(),
	openDesktopExternalUrlMock: vi.fn(),
	resolveLatestDesktopDownloadUrlMock: vi.fn(),
}));

vi.mock("@workspace/platform/desktop", () => ({
	isDesktopRuntime: isDesktopRuntimeMock,
	openDesktopExternalUrl: openDesktopExternalUrlMock,
}));

vi.mock("@/lib/desktop-release", () => ({
	resolveLatestDesktopDownloadUrl: resolveLatestDesktopDownloadUrlMock,
}));

beforeEach(() => {
	isDesktopRuntimeMock.mockReturnValue(false);
	openDesktopExternalUrlMock.mockResolvedValue(true);
	resolveLatestDesktopDownloadUrlMock.mockResolvedValue(
		"https://example.com/graneri.dmg",
	);
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("NavHelp", () => {
	it("opens keyboard shortcuts with Command-Slash", async () => {
		render(
			<SidebarProvider>
				<NavHelp />
			</SidebarProvider>,
		);

		fireEvent.keyDown(document, {
			code: "Slash",
			key: "/",
			metaKey: true,
		});

		expect(
			await screen.findByRole("heading", { name: "Keyboard shortcuts" }),
		).not.toBeNull();
		expect(screen.getByText("/")).not.toBeNull();
	});

	it("opens the desktop download from the help menu", async () => {
		const input = userEvent.setup();

		render(
			<SidebarProvider>
				<NavHelp />
			</SidebarProvider>,
		);

		await input.click(
			screen.getByRole("button", { name: "Help and downloads" }),
		);
		await input.click(
			await screen.findByRole("menuitem", {
				name: "Download app",
			}),
		);

		await waitFor(() => {
			expect(resolveLatestDesktopDownloadUrlMock).toHaveBeenCalledOnce();
			expect(openDesktopExternalUrlMock).toHaveBeenCalledWith(
				"https://example.com/graneri.dmg",
			);
		});
	});

	it("opens and filters the keyboard shortcuts sheet", async () => {
		const input = userEvent.setup();

		render(
			<SidebarProvider>
				<NavHelp />
			</SidebarProvider>,
		);

		await input.click(
			screen.getByRole("button", { name: "Help and downloads" }),
		);
		await input.click(
			await screen.findByRole("menuitem", { name: "Keyboard shortcuts" }),
		);

		await screen.findByRole("heading", {
			name: "Keyboard shortcuts",
		});
		expect(screen.getByText("Inbox")).not.toBeNull();
		expect(screen.getByText("U")).not.toBeNull();
		expect(screen.getByText("Calendar")).not.toBeNull();
		expect(screen.getByText("Y")).not.toBeNull();
		expect(screen.getByText("Automations")).not.toBeNull();
		expect(screen.getByText("A")).not.toBeNull();
		expect(screen.getByText("Shared")).not.toBeNull();
		expect(screen.getByText("S")).not.toBeNull();

		const searchInput = screen.getByRole("textbox", {
			name: "Search shortcuts",
		});

		expect(document.activeElement).toBe(searchInput);

		await input.type(searchInput, "inbox");

		expect(screen.getByText("Inbox")).not.toBeNull();
		expect(screen.queryByText("Ask AI")).toBeNull();

		await input.keyboard("{Escape}");

		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(document.activeElement).toBe(
				screen.getByRole("button", { name: "Help and downloads" }),
			);
		});

		fireEvent.keyDown(document, {
			code: "Slash",
			key: "/",
			metaKey: true,
		});
		await screen.findByRole("heading", { name: "Keyboard shortcuts" });
		expect(screen.getByText("Ask AI")).not.toBeNull();
		expect(
			screen
				.getByRole("textbox", { name: "Search shortcuts" })
				.getAttribute("value"),
		).toBe("");
	});

	it("returns focus to the composer when the shortcut opened the sheet", async () => {
		const input = userEvent.setup();

		render(
			<SidebarProvider>
				<textarea aria-label="Composer" />
				<NavHelp />
			</SidebarProvider>,
		);

		const composer = screen.getByRole("textbox", { name: "Composer" });
		composer.focus();
		fireEvent.keyDown(composer, {
			code: "Slash",
			key: "/",
			metaKey: true,
		});
		await screen.findByRole("heading", { name: "Keyboard shortcuts" });

		await input.keyboard("{Escape}");

		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(document.activeElement).toBe(composer);
		});
	});

	it("keeps keyboard shortcuts available in the desktop app", async () => {
		isDesktopRuntimeMock.mockReturnValue(true);
		const input = userEvent.setup();

		render(
			<SidebarProvider>
				<NavHelp />
			</SidebarProvider>,
		);

		await input.click(
			screen.getByRole("button", { name: "Help and downloads" }),
		);

		expect(screen.queryByRole("menuitem", { name: "Download app" })).toBeNull();
		expect(
			screen.getByRole("menuitem", { name: "Keyboard shortcuts" }),
		).not.toBeNull();
	});
});
