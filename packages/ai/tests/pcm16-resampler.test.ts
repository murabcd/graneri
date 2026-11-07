import { describe, expect, it } from "vitest";
import { createPcm16Resampler } from "../src/pcm16-resampler.mjs";

const encode = (samples: number[]) => {
	const pcm16 = Int16Array.from(samples);

	return Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength).toString(
		"base64",
	);
};

const decode = (base64Value: string) => {
	const buffer = Buffer.from(base64Value, "base64");

	return Array.from(
		new Int16Array(
			buffer.buffer,
			buffer.byteOffset,
			Math.floor(buffer.byteLength / Int16Array.BYTES_PER_ELEMENT),
		),
	);
};

describe("createPcm16Resampler", () => {
	it("passes audio through unchanged when the sample rate already matches", () => {
		const resample = createPcm16Resampler(24_000, 24_000);
		const input = encode([100, -200, 300]);

		expect(resample(input)).toBe(input);
	});

	it("averages samples when downsampling by an exact integer factor", () => {
		const resample = createPcm16Resampler(48_000, 24_000);
		const output = decode(resample(encode([1000, 3000, 5000, 7000])));

		expect(output).toEqual([2000, 6000]);
	});

	it("preserves leftover samples across chunk boundaries", () => {
		const resample = createPcm16Resampler(48_000, 24_000);

		expect(decode(resample(encode([1000, 3000, 5000])))).toEqual([2000]);
		expect(decode(resample(encode([7000])))).toEqual([6000]);
	});

	it("carries a split sample byte across chunk boundaries", () => {
		const resample = createPcm16Resampler(48_000, 24_000);
		const bytes = Buffer.from(Int16Array.from([1000, 3000, 5000, 7000]).buffer);

		expect(decode(resample(bytes.subarray(0, 5).toString("base64")))).toEqual([
			2000,
		]);
		expect(decode(resample(bytes.subarray(5).toString("base64")))).toEqual([
			6000,
		]);
	});

	it("produces the same interpolated samples for chunked and whole input", () => {
		const samples = Array.from({ length: 4_410 }, (_, index) =>
			Math.round(Math.sin(index / 7) * 20_000),
		);
		const whole = decode(createPcm16Resampler(44_100, 24_000)(encode(samples)));
		const chunked = createPcm16Resampler(44_100, 24_000);
		const bytes = Buffer.from(encode(samples), "base64");
		const chunkedOutput: number[] = [];
		for (let offset = 0; offset < bytes.length; offset += 333) {
			chunkedOutput.push(
				...decode(
					chunked(bytes.subarray(offset, offset + 333).toString("base64")),
				),
			);
		}

		expect(whole.length).toBe(
			Math.ceil((samples.length - 1) / (44_100 / 24_000)),
		);
		expect(chunkedOutput).toEqual(whole);
	});
});
