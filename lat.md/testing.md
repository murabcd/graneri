# Testing

Graneri combines example regressions with small Tear models for sequence-dependent contracts. Models exercise real modules and run in the shared AI package's normal and affected test commands.

- [[architecture]] describes ownership and executable verification.
- [[assistant-runs]] owns broadcast disposal and reconnect behavior.
- [[transcription]] owns streaming audio conversion.
- [[packages/ai/tests/pcm16-resampler.tear.ts]] checks `chunk-independent-48000`, `chunk-independent-44100`, and `chunk-independent-16000` against contiguous conversion after each feed or restart.
- [[packages/ai/tests/hosted-chat-stream-lifecycle.tear.ts]] checks `disposed-source-cancelled` and `disposed-downstream-ended` across startup, closure, failure, and subscription pressure.
- [[packages/ai/tests/hosted-chat-stream-replay.tear.ts]] checks `replay-without-loss-or-duplication` and `replay-covers-requested-tail` during concurrent publication and reconnects, including split UTF-16 surrogate pairs.

## Running models

The normal test path runs 200 seeded trials per model, while explicit Tear invocations support deeper searches and exact failure replay.

Run `bun run test:tear` from the repository root. The AI package owns the Tear dependency and includes models in its regular TypeScript check. Its Effect dev dependency satisfies Tear's exported declaration imports, even though these local models use no Effect runtime. `bun run test:affected` selects affected Vitest tests and always runs the small model suite. All models run without known-bug masks.

From `packages/ai`, run the deeper sweep with:

```sh
bunx tear test tests/*.tear.ts --seeds 1..5 --runs 200 --max-steps 30
```

Stream models declare concurrency 3; PCM conversion is synchronous. Hosts retain only delivery receipts and resource probes needed to check the contract. The replay model compares UTF-16 code-unit numbers because Tear's JSON protocol rejects isolated surrogate strings. Actions also carry code-unit numbers, so split surrogate pairs still reach the real broadcaster.

## Broadcast startup regression

Starting an already disposed broadcast must cancel the unused upstream source, while the returned downstream stream completes normally.

[The broadcast implementation](../packages/ai/src/hosted-chat-stream-broadcast.mjs) previously acquired a reader and returned from its producer loop without cancelling it. Direct verification showed that its downstream stream already closed normally; the confirmed defect was the uncancelled upstream source. Startup now cancels the source after disposal or rejected attachment, and the lifecycle model has no mask or alternate buggy mode.

The original two-step `close → start` counterexample now passes, including exact replay from `packages/ai`:

```sh
bunx tear test tests/hosted-chat-stream-lifecycle.tear.ts --replay tpbt1_VFBCVAEBsxiADk5zZUMCAAECAAAAAQACAAAAAgAAAAEAAgArQTKv --twice
```

## Superseded examples and sensitivity

Only the two PCM examples for leftover samples and split sample bytes are superseded by the chunk-boundary model. The exact arithmetic example and long interpolated-stream regression remain because they protect separate failures.

The models caught temporarily dropping a carried PCM byte, dropping leftover PCM samples, removing upstream cancellation from normal closure, and repeating an already received coalesced delta prefix. Every fault shrank, reproduced with `--twice`, and was removed. These mutations are sensitivity checks, not outstanding product bugs.

The duplicate-replay mutation shrank to two steps and used token `tpbt1_VFBCVAEBAxkeFdZKI4UCAAAIAAAAAgECAAAIAAAGCAAAAAEAAgCIp-C5`. The unchanged replay model passed 200 trials before planting the fault. The deeper sweep subsequently passed 1,000 trials per model and 90,000 steps in total with no failures or masks; this covers these focused contracts rather than establishing absence of bugs elsewhere in the repository.
