// Local-only CLI: prints actual measurements; never writes persistent state.
import { benchmarkIntelligence } from "./intelligence-benchmark.mjs";
const iterations = process.argv[2] === undefined ? 100 : Number(process.argv[2]);
const nodes = process.argv[3] === undefined ? 32 : Number(process.argv[3]);
try {
  const result = benchmarkIntelligence({ iterations, nodes });
  process.stdout.write(JSON.stringify({
    ...result, runtime: process.version, platform: process.platform,
    architecture: process.arch,
  }, null, 2) + "\n");
} catch (error) {
  process.stderr.write(String(error.message) + "\n");
  process.exitCode = 1;
}
