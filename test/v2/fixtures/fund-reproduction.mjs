import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runtimeConfig } from "../../../src/v2/spark.mjs";

export function fundLoopbackReproduction(env = process.env) {
  return loopbackReproduction(env, "FUND");
}

export function holdingsLoopbackReproduction(env = process.env) {
  return loopbackReproduction(env, "HOLDINGS");
}

function loopbackReproduction(env, scope) {
  const configPath = env[`SHUDUO_TEST_${scope}_MODEL_CONFIG`];
  const outputPath = env[`SHUDUO_TEST_${scope}_OUTPUT_DIR`];
  if (configPath === undefined && outputPath === undefined) return;
  const invalid = () => new Error(`LOCAL_${scope}_REPRODUCTION_CONFIG_INVALID`);
  if (!configPath || !outputPath) throw invalid();
  let model, baseUrl, apiKey;
  try {
    const file = lstatSync(configPath);
    if (!file.isFile() || (file.mode & 0o077) !== 0 || file.size > 4096 ||
        (process.getuid && file.uid !== process.getuid())) throw invalid();
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    if (Object.keys(config).length !== 3 || typeof config.model !== "string" ||
        !/^[A-Za-z0-9._/-]{1,90}$/.test(config.model) || typeof config.apiKey !== "string" ||
        !/^[A-Za-z0-9._~-]{8,256}$/.test(config.apiKey) || typeof config.baseUrl !== "string") throw invalid();
    const url = new URL(config.baseUrl);
    if (url.protocol !== "https:" || !["127.0.0.1", "[::1]"].includes(url.hostname) ||
        url.pathname !== "/v1" || url.username || url.password || url.search || url.hash) throw invalid();
    model = config.model;
    baseUrl = url.href;
    apiKey = config.apiKey;
  } catch {
    throw invalid();
  }
  if (!runtimeConfig(env).available) throw new Error(`LOCAL_${scope}_REPRODUCTION_SPARK_UNAVAILABLE`);
  const outputDir = resolve(outputPath);
  // An existing record is never overwritten by another run.
  mkdirSync(outputDir, { mode: 0o700 });
  return { model, baseUrl, apiKey, outputDir, scope };
}
