import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// Keep large fixture writes from starving test deadlines under load.
		maxWorkers: 2,
		include: ["./**/*.test.ts"],
		environment: "edge-runtime",
	},
});
