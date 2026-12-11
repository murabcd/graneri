# Testing

Graneri combines example regressions with small Tear models for sequence-dependent contracts. Models exercise real modules and run in the shared AI package's normal and affected test commands.

- [[architecture]] describes ownership and executable verification.
- [[transcription]] owns streaming audio conversion.
- [[packages/ai/tests/pcm16-resampler.tear.ts]] checks `chunk-independent-48000`, `chunk-independent-44100`, and `chunk-independent-16000` against contiguous conversion after each feed or restart.

## Running models

The normal test path runs 200 seeded trials per model, while explicit Tear invocations support deeper searches and exact failure replay.

Run `bun run test:tear` from the repository root. The AI package owns the Tear dependency and includes models in its regular TypeScript check. Its Effect dev dependency satisfies Tear's exported declaration imports, even though these local models use no Effect runtime. `bun run test:affected` selects affected Vitest tests and always runs the small model suite.

From `packages/ai`, run the PCM model directly with:

```sh
bunx tear test tests/pcm16-resampler.tear.ts --runs 200 --seed 1
```

## PCM chunk integrity

Chunked conversion must produce the same PCM bytes as contiguous conversion at the integer downsampling, interpolated downsampling, and upsampling rates covered by the model.

Hosts retain only input and output receipts needed to compare the real resamplers. The model caught temporarily dropping a carried byte and dropping leftover integer-factor samples. Both faults shrank, reproduced with `--twice`, and were removed.

Only the two examples for leftover samples and split sample bytes are superseded by this model. The exact arithmetic example and long interpolated-stream regression remain because they protect separate failures.
