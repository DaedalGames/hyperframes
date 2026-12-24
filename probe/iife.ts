const { loadHyperframeRuntimeSource } = await import(
  process.cwd() + "/packages/core/src/inline-scripts/hyperframe.ts"
);
await Bun.write(process.argv[2]!, loadHyperframeRuntimeSource()!);
