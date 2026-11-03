import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import type { FileUIPart } from "ai";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	FileAttachmentCard,
	FileAttachmentCards,
} from "@/components/ai-elements/file-attachment-cards";
import {
	formatFileSize,
	getChatFileSizeBytes,
} from "@/lib/chat-file-attachment";
import { isDownloadableUrl } from "@/lib/download-file";

const file: FileUIPart = {
	type: "file",
	filename: "report.pdf",
	mediaType: "application/pdf",
	providerMetadata: {
		graneri: { sizeBytes: 2_483_200, storageId: "storage_report" },
	},
	url: "https://files.example.test/report.pdf",
};

const image: FileUIPart = {
	type: "file",
	filename: "workspace.png",
	mediaType: "image/png",
	url: "data:image/png;base64,preview",
};

afterEach(() => {
	cleanup();
});

describe("chat file attachments", () => {
	it("reads and formats Graneri file size metadata", () => {
		expect(getChatFileSizeBytes(file)).toBe(2_483_200);
		expect(
			getChatFileSizeBytes({
				...file,
				providerMetadata: { graneri: { sizeBytes: 2_483_200 } },
			}),
		).toBe(2_483_200);
		expect(formatFileSize(2_483_200)).toBe("2.4 MB");
	});

	it("only exposes safe download URLs", () => {
		expect(isDownloadableUrl(file.url)).toBe(true);
		expect(isDownloadableUrl("javascript:alert(1)")).toBe(false);
	});

	it("renders the compact pill as a downloadable attachment", () => {
		const onDownload = vi.fn();
		render(
			createElement(FileAttachmentCard, {
				canDownload: true,
				file,
				isDownloading: false,
				onDownload,
				variant: "pill",
			}),
		);

		const downloadButton = screen.getByRole("button", {
			name: "Download report.pdf",
		});
		fireEvent.click(downloadButton);
		expect(onDownload).toHaveBeenCalledWith(file);
	});

	it("shows progress while downloading and saves with the original filename", async () => {
		let finishDownload: (() => void) | undefined;
		let downloadRequest: { filename: string; url: string } | undefined;
		const downloadFile = (request: { filename: string; url: string }) => {
			downloadRequest = request;
			return new Promise<void>((resolve) => {
				finishDownload = resolve;
			});
		};

		render(
			createElement(FileAttachmentCards, {
				align: "start",
				downloadFile,
				files: [file],
			}),
		);
		fireEvent.click(
			screen.getByRole("button", { name: "Download report.pdf" }),
		);

		expect(screen.getByText("PDF · Downloading · 2.4 MB")).toBeTruthy();
		expect(
			screen
				.getByRole("button", { name: "Downloading report.pdf" })
				.hasAttribute("disabled"),
		).toBe(true);

		expect(downloadRequest).toEqual({
			filename: "report.pdf",
			url: file.url,
		});
		finishDownload?.();
		await waitFor(() => {
			expect(
				screen.getByRole("button", { name: "Download report.pdf" }),
			).toBeTruthy();
		});
	});

	it("downloads only the image selected in the preview", async () => {
		let downloadRequest: { filename: string; url: string } | undefined;
		const downloadFile = async (request: { filename: string; url: string }) => {
			downloadRequest = request;
		};

		render(
			createElement(FileAttachmentCards, {
				align: "start",
				downloadFile,
				files: [
					image,
					{
						...image,
						filename: "dashboard.png",
						url: "data:image/png;base64,dashboard",
					},
				],
			}),
		);

		fireEvent.click(screen.getByRole("button", { name: "workspace.png" }));
		fireEvent.click(
			screen.getByRole("button", { name: "Download workspace.png" }),
		);

		await waitFor(() => {
			expect(downloadRequest).toEqual({
				filename: "workspace.png",
				url: image.url,
			});
		});
	});
});
