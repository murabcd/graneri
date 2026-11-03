import assert from "node:assert/strict";
import test from "node:test";
import { createDesktopAppMenuTemplate } from "../src/desktop-app-menu-template.mjs";

const noop = () => {};

const createTemplate = (desktopViewCommands, overrides = {}) =>
	createDesktopAppMenuTemplate({
		appName: () => "Graneri",
		confirmAndQuitCompletely: noop,
		desktopViewCommands,
		handleCheckForUpdates: noop,
		handleTrayQuit: noop,
		hideApp: noop,
		openLearnMore: noop,
		recordPerformanceTrace: noop,
		showLogsInFinder: noop,
		showAboutMessageBox: noop,
		showMainWindow: noop,
		toggleUnifiedLog: noop,
		...overrides,
	});

test("Settings entries share the same window navigation action", () => {
	const calls = [];
	const template = createTemplate(
		{
			goHome: noop,
			navigateBack: noop,
			navigateForward: noop,
			openAskAi: noop,
			openAutomations: noop,
			openCalendar: noop,
			openInbox: noop,
			openSearch: noop,
			openShared: noop,
			reload: noop,
			toggleSidebar: noop,
		},
		{
			showMainWindow: (navigation) => calls.push(navigation),
		},
	);

	template[0].submenu.find((item) => item.label === "Settings").click();
	template
		.find((item) => item.label === "View")
		.submenu.find((item) => item.label === "Settings")
		.click();

	assert.deepEqual(calls, [
		{ pathname: "/settings" },
		{ pathname: "/settings" },
	]);
});

test("custom View menu items invoke their matching commands", () => {
	const calls = [];
	const desktopViewCommands = Object.fromEntries(
		[
			"goHome",
			"navigateBack",
			"navigateForward",
			"openAskAi",
			"openAutomations",
			"openCalendar",
			"openInbox",
			"openSearch",
			"openShared",
			"reload",
			"toggleSidebar",
		].map((command) => [command, () => calls.push(command)]),
	);
	const viewMenu = createTemplate(desktopViewCommands).find(
		(item) => item.label === "View",
	);

	for (const item of viewMenu.submenu) {
		item.click?.();
	}

	assert.deepEqual(calls, [
		"toggleSidebar",
		"goHome",
		"openInbox",
		"openAskAi",
		"openCalendar",
		"openAutomations",
		"openShared",
		"openSearch",
		"reload",
		"navigateBack",
		"navigateForward",
	]);
});
