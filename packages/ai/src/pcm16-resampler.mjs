const clampPcm16Sample = (value) =>
	Math.max(-32768, Math.min(32767, Math.round(value)));

/**
 * Decodes base64 PCM16 chunks while carrying a split trailing byte into the
 * next chunk, so odd-length transport chunks never shift sample alignment.
 */
const createPcm16ChunkDecoder = () => {
	let carriedBytes = new Uint8Array(0);

	return (base64Value) => {
		const decoded = Buffer.from(base64Value, "base64");
		// A fresh buffer is always aligned; pooled Buffers may start at an odd
		// byte offset that an Int16Array view cannot use.
		const bytes = new Uint8Array(carriedBytes.length + decoded.byteLength);
		bytes.set(carriedBytes);
		bytes.set(decoded, carriedBytes.length);
		const sampleCount = Math.floor(bytes.length / Int16Array.BYTES_PER_ELEMENT);
		carriedBytes = bytes.slice(sampleCount * Int16Array.BYTES_PER_ELEMENT);
		return new Int16Array(bytes.buffer, 0, sampleCount);
	};
};

const encodeBase64Pcm16 = (pcm16Samples) =>
	Buffer.from(
		pcm16Samples.buffer,
		pcm16Samples.byteOffset,
		pcm16Samples.byteLength,
	).toString("base64");

const createIntegerFactorDownsampler = (factor) => {
	const decodePcm16 = createPcm16ChunkDecoder();
	let remainder = new Int16Array(0);

	return (base64Value) => {
		const pcm16 = decodePcm16(base64Value);
		const nextInput = new Int16Array(remainder.length + pcm16.length);
		nextInput.set(remainder);
		nextInput.set(pcm16, remainder.length);

		const outputLength = Math.floor(nextInput.length / factor);
		if (outputLength <= 0) {
			remainder = nextInput;
			return "";
		}

		const output = new Int16Array(outputLength);

		for (let index = 0; index < outputLength; index += 1) {
			const start = index * factor;
			let sum = 0;

			for (let offset = 0; offset < factor; offset += 1) {
				sum += nextInput[start + offset];
			}

			output[index] = clampPcm16Sample(sum / factor);
		}

		remainder = nextInput.slice(outputLength * factor);
		return encodeBase64Pcm16(output);
	};
};

/**
 * Linear-interpolating resampler whose output sample `k` always reads input
 * position `k * inputRate / outputRate` in the whole stream, so chunked input
 * produces the same samples as one contiguous buffer.
 */
const createInterpolatingResampler = ({ inputRate, outputRate }) => {
	const decodePcm16 = createPcm16ChunkDecoder();
	const sampleRatio = inputRate / outputRate;
	let remainder = new Float32Array(0);
	/** Stream index of `remainder[0]`. */
	let remainderStart = 0;
	/** Stream index of the next output sample. */
	let nextOutputIndex = 0;

	return (base64Value) => {
		const pcm16 = decodePcm16(base64Value);
		const nextInput = new Float32Array(remainder.length + pcm16.length);
		nextInput.set(remainder);

		for (let index = 0; index < pcm16.length; index += 1) {
			nextInput[remainder.length + index] = pcm16[index] / 32768;
		}

		const samples = [];
		for (;;) {
			const position = nextOutputIndex * sampleRatio - remainderStart;
			const leftIndex = Math.floor(position);
			if (leftIndex + 1 >= nextInput.length) {
				break;
			}
			const blend = position - leftIndex;
			const sample =
				nextInput[leftIndex] +
				(nextInput[leftIndex + 1] - nextInput[leftIndex]) * blend;
			samples.push(clampPcm16Sample(sample * 32768));
			nextOutputIndex += 1;
		}

		const consumedSamples = Math.min(
			nextInput.length,
			Math.max(0, Math.floor(nextOutputIndex * sampleRatio - remainderStart)),
		);
		remainder = nextInput.slice(consumedSamples);
		remainderStart += consumedSamples;

		return samples.length > 0
			? encodeBase64Pcm16(Int16Array.from(samples))
			: "";
	};
};

export const createPcm16Resampler = (inputRate, outputRate) => {
	if (
		!Number.isFinite(inputRate) ||
		!Number.isFinite(outputRate) ||
		inputRate <= 0 ||
		outputRate <= 0
	) {
		throw new Error("Audio sample rate is invalid.");
	}

	if (inputRate === outputRate) {
		return (base64Value) => base64Value;
	}

	const exactFactor = inputRate / outputRate;
	if (
		exactFactor > 1 &&
		Number.isInteger(exactFactor) &&
		Number.isSafeInteger(exactFactor)
	) {
		return createIntegerFactorDownsampler(exactFactor);
	}

	return createInterpolatingResampler({
		inputRate,
		outputRate,
	});
};
