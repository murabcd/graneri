import assert from "node:assert/strict";
import test from "node:test";
import { createElectronBuilderConfig } from "../electron-builder.config.mjs";

test("desktop builder keeps local mac packages ad-hoc signed", () => {
	const config = createElectronBuilderConfig({ env: {} });

	assert.equal(config.appId, "dev.graneri.desktop");
	assert.equal(config.forceCodeSigning, false);
	assert.equal(config.mac.identity, "-");
	assert.equal(config.mac.notarize, false);
});

test("desktop builder requires signed and notarized production mac packages", () => {
	const config = createElectronBuilderConfig({
		env: {
			GRANERI_ENV_MODE: "production",
		},
	});

	assert.equal(config.appId, "com.graneri.desktop");
	assert.equal(config.forceCodeSigning, true);
	assert.equal(config.mac.identity, undefined);
	assert.equal(config.mac.notarize, true);
});

test("desktop builder allows explicit production signing identity", () => {
	const config = createElectronBuilderConfig({
		env: {
			GRANERI_ENV_MODE: "production",
			GRANERI_MAC_SIGNING_IDENTITY:
				"Developer ID Application: Graneri (QZ7DHHLN25)",
		},
	});

	assert.equal(config.forceCodeSigning, true);
	assert.equal(
		config.mac.identity,
		"Developer ID Application: Graneri (QZ7DHHLN25)",
	);
	assert.equal(config.mac.notarize, true);
});
