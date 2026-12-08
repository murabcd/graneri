const assert = require("node:assert/strict");
const test = require("node:test");
const {
	desktopIpcContract,
} = require("../../../packages/platform/src/desktop-ipc-contract.ts");
const {
	createGraneriDesktopApi,
	shouldExposeTestHooks,
} = require("../src/preload-api.cjs");

const createIpcRenderer = () => {
	const listeners = new Map();
	const ipcRenderer = {
		invocations: [],
		removedListeners: [],
		invoke(channel, ...args) {
			this.invocations.push({ args, channel });
			return Promise.resolve({ args, channel });
		},
		on(channel, handler) {
			listeners.set(channel, handler);
		},
		removeListener(channel, handler) {
			this.removedListeners.push({ channel, handler });
			if (listeners.get(channel) === handler) {
				listeners.delete(channel);
			}
		},
		emit(channel, payload) {
			const handler = listeners.get(channel);
			assert.equal(typeof handler, "function");
			handler({ sender: "test" }, payload);
		},
		getListener(channel) {
			return listeners.get(channel);
		},
	};

	return ipcRenderer;
};

const createApi = (options = {}) => {
	const ipcRenderer = createIpcRenderer();
	const api = createGraneriDesktopApi({
		env: options.env ?? { NODE_ENV: "test" },
		ipcRenderer,
		platform: options.platform ?? "darwin",
	});

	return { api, ipcRenderer };
};

test("forwards subscription payloads and removes the same handler on cleanup", () => {
	const { api, ipcRenderer } = createApi();
	const payload = { status: "prompting" };
	const received = [];

	const unsubscribe = api.onMeetingDetectionState((state) => {
		received.push(state);
	});
	const registeredHandler = ipcRenderer.getListener(
		desktopIpcContract.subscribe.onMeetingDetectionState,
	);

	ipcRenderer.emit(
		desktopIpcContract.subscribe.onMeetingDetectionState,
		payload,
	);
	unsubscribe();

	assert.deepEqual(received, [payload]);
	assert.deepEqual(ipcRenderer.removedListeners, [
		{
			channel: desktopIpcContract.subscribe.onMeetingDetectionState,
			handler: registeredHandler,
		},
	]);
	assert.equal(
		ipcRenderer.getListener(
			desktopIpcContract.subscribe.onMeetingDetectionState,
		),
		undefined,
	);
});

test("exposes desktop test hooks only outside production unless explicitly enabled", async () => {
	assert.equal(shouldExposeTestHooks({ NODE_ENV: "production" }), false);
	assert.equal(
		shouldExposeTestHooks({
			NODE_ENV: "production",
			GRANERI_ENABLE_TEST_HOOKS: "1",
		}),
		true,
	);

	const productionApi = createApi({ env: { NODE_ENV: "production" } }).api;
	assert.equal(productionApi.test, undefined);

	const { api, ipcRenderer } = createApi({
		env: { NODE_ENV: "production", GRANERI_ENABLE_TEST_HOOKS: "1" },
	});

	await api.test.showMeetingWidget();
	await api.test.resetMeetingDetection();
	await api.test.getTrayCalendarState();

	assert.deepEqual(ipcRenderer.invocations, [
		{
			args: [],
			channel: desktopIpcContract.testInvoke.showMeetingWidget,
		},
		{
			args: [],
			channel: desktopIpcContract.testInvoke.resetMeetingDetection,
		},
		{
			args: [],
			channel: desktopIpcContract.testInvoke.getTrayCalendarState,
		},
	]);
});
