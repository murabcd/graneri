import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
	localNodeArchiveHashes,
	localNodeVersion,
	localPythonArchives,
	localPythonModules,
	localPythonRelease,
	localPythonVersion,
} from "../src/local-runtime-contract.mjs";

const execFileAsync = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const requirementsPath = join(packageRoot, "local-runtime/requirements.txt");
export const generatedLocalRuntimePath = join(
	packageRoot,
	".generated/local-runtime",
);

const verifyLocalPython = async (directory) => {
	const python = join(directory, "python/bin/python3");
	const { stdout } = await execFileAsync(
		python,
		[
			"-I",
			"-B",
			"-c",
			`import importlib, sys; [importlib.import_module(name) for name in ${JSON.stringify(localPythonModules)}]; print(sys.version.split()[0])`,
		],
		{ timeout: 60_000, maxBuffer: 100_000 },
	);
	if (stdout.trim() !== localPythonVersion)
		throw new Error(
			"Managed Python version does not match the runtime contract.",
		);
};

// pip writes the absolute staging interpreter path into console-script
// shebangs. Rewrite them to the relocatable form the standalone distribution
// already uses for its own launchers, so they run from any install location.
const relocatableShebang = (interpreter) =>
	`#!/bin/sh\n'''exec' "$(dirname -- "$(realpath -- "$0")")/${interpreter}" "$0" "$@"\n' '''`;

// Reads only the first line so the interpreter binaries are never loaded.
const readShebang = async (path) => {
	const file = await open(path);
	try {
		const { buffer, bytesRead } = await file.read({
			buffer: Buffer.alloc(1024),
		});
		const head = buffer.subarray(0, bytesRead).toString("latin1");
		return head.startsWith("#!") ? head.split("\n", 1)[0] : undefined;
	} finally {
		await file.close();
	}
};

const readPythonLaunchers = async (directory) => {
	const binDirectory = join(directory, "python/bin");
	const entries = await readdir(binDirectory, { withFileTypes: true });
	const launchers = await Promise.all(
		entries
			.filter((entry) => entry.isFile())
			.map(async (entry) => {
				const path = join(binDirectory, entry.name);
				return { path, shebang: await readShebang(path) };
			}),
	);
	return launchers.filter(({ shebang }) => shebang !== undefined);
};

const relocatePythonLaunchers = async (directory) => {
	const stagedInterpreterPrefix = `#!${join(directory, "python/bin")}/`;
	const launchers = await readPythonLaunchers(directory);
	await Promise.all(
		launchers
			.filter(({ shebang }) => shebang.startsWith(stagedInterpreterPrefix))
			.map(async ({ path, shebang }) => {
				const content = await readFile(path, "utf8");
				await writeFile(
					path,
					`${relocatableShebang(basename(shebang.slice(2)))}${content.slice(shebang.length)}`,
				);
			}),
	);
};

const verifyPythonLaunchers = async (directory) => {
	const launchers = await readPythonLaunchers(directory);
	const pinned = launchers.filter(({ shebang }) => shebang !== "#!/bin/sh");
	if (pinned.length > 0)
		throw new Error(
			`Managed Python launchers reference absolute interpreters: ${pinned.map(({ path }) => basename(path)).join(", ")}.`,
		);
};

export const verifyLocalRuntime = async (directory) => {
	const [, , { stdout }] = await Promise.all([
		verifyLocalPython(directory),
		verifyPythonLaunchers(directory),
		execFileAsync(join(directory, "node/bin/node"), ["--version"], {
			timeout: 10_000,
			env: {},
		}),
	]);
	if (stdout.trim() !== `v${localNodeVersion}`)
		throw new Error(
			"Managed Node version does not match the runtime contract.",
		);
};

const extractRuntimeArchive = async ({
	url,
	sha256,
	directory,
	members = [],
}) => {
	const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
	if (!response.ok || !response.body)
		throw new Error(`Runtime download failed: ${response.status}.`);
	const bytes = Buffer.from(await response.arrayBuffer());
	if (createHash("sha256").update(bytes).digest("hex") !== sha256)
		throw new Error("Runtime archive checksum is invalid.");
	const archivePath = join(directory, `${randomUUID()}.tar.gz`);
	await writeFile(archivePath, bytes);
	await execFileAsync(
		"/usr/bin/tar",
		["-xzf", archivePath, "-C", directory, ...members],
		{ timeout: 60_000 },
	);
	await rm(archivePath);
};

export const prepareLocalRuntime = async () => {
	if (process.platform !== "darwin")
		throw new Error("The managed local runtime currently requires macOS.");
	const archive = localPythonArchives[process.arch];
	if (!archive)
		throw new Error(`Unsupported local runtime architecture: ${process.arch}.`);
	const [requirements, preparation] = await Promise.all([
		readFile(requirementsPath),
		readFile(fileURLToPath(import.meta.url)),
	]);
	// Hashing this script too means layout fixes regenerate cached runtimes.
	const fingerprint = createHash("sha256")
		.update(archive.sha256)
		.update(localNodeArchiveHashes[process.arch])
		.update(requirements)
		.update(preparation)
		.digest("hex");
	let currentFingerprint;
	try {
		currentFingerprint = await readFile(
			join(generatedLocalRuntimePath, "fingerprint"),
			"utf8",
		);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	if (currentFingerprint === fingerprint) {
		await verifyLocalRuntime(generatedLocalRuntimePath);
		return generatedLocalRuntimePath;
	}
	const staging = `${generatedLocalRuntimePath}-${randomUUID()}`;
	await mkdir(staging, { recursive: true });
	try {
		const filename = `cpython-${localPythonVersion}+${localPythonRelease}-${archive.target}-install_only_stripped.tar.gz`;
		const url = `https://github.com/astral-sh/python-build-standalone/releases/download/${localPythonRelease}/${encodeURIComponent(filename)}`;
		const nodeDirectory = `node-v${localNodeVersion}-darwin-${process.arch}`;
		const downloads = await Promise.allSettled([
			extractRuntimeArchive({
				url,
				sha256: archive.sha256,
				directory: staging,
			}),
			extractRuntimeArchive({
				url: `https://nodejs.org/dist/v${localNodeVersion}/${nodeDirectory}.tar.gz`,
				sha256: localNodeArchiveHashes[process.arch],
				directory: staging,
				members: [`${nodeDirectory}/bin/node`, `${nodeDirectory}/LICENSE`],
			}),
		]);
		for (const result of downloads)
			if (result.status === "rejected") throw result.reason;
		await rename(join(staging, nodeDirectory), join(staging, "node"));
		await execFileAsync(
			join(staging, "python/bin/python3"),
			[
				"-I",
				"-m",
				"pip",
				"--isolated",
				"install",
				"--disable-pip-version-check",
				"--require-hashes",
				"--only-binary=:all:",
				"--no-deps",
				"-r",
				requirementsPath,
			],
			{ timeout: 300_000, maxBuffer: 2_000_000 },
		);
		await relocatePythonLaunchers(staging);
		await verifyLocalRuntime(staging);
		await writeFile(join(staging, "fingerprint"), fingerprint);
		await rm(generatedLocalRuntimePath, { recursive: true, force: true });
		await rename(staging, generatedLocalRuntimePath);
		return generatedLocalRuntimePath;
	} finally {
		await rm(staging, { recursive: true, force: true });
	}
};

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
	await prepareLocalRuntime();
