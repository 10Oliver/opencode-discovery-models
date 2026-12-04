#!/usr/bin/env node
import path from "node:path";
import os from "node:os";
import type { ProviderConfig } from "../types.js";
import { runDiscoveryForProviders } from "../core/discovery.js";
import { isObject, readJsonFile } from "../core/utils.js";

const configPath =
  process.argv[2] ??
  path.join(os.homedir(), ".config", "opencode", "opencode.json");

const rawConfig = readJsonFile<Record<string, unknown>>(configPath);
if (!isObject(rawConfig)) {
  console.error(`No se pudo leer la configuración en: ${configPath}`);
  process.exit(1);
}

const providers = (
  isObject(rawConfig.providers)
    ? rawConfig.providers
    : isObject(rawConfig.provider)
      ? rawConfig.provider
      : {}
) as Record<string, ProviderConfig>;

const reports = await runDiscoveryForProviders(providers, { debug: true });

if (reports.length === 0) {
  console.log("No se descubrieron modelos.");
  process.exit(0);
}

for (const report of reports) {
  console.log(
    `\n=== Provider: ${report.providerKey} (source: ${report.source}) ===`
  );
  const rows = Object.entries(report.models).map(([id, m]) => ({
    id,
    name: m.name,
    "in $/1M": m.cost?.input ?? "-",
    "out $/1M": m.cost?.output ?? "-",
    context: m.limit?.context ?? "-",
    "input cap": m.limit?.input ?? "-",
    inputs: m.modalities?.input ? m.modalities.input.join(",") : "-",
    efforts: m.variants ? Object.keys(m.variants).join(",") : "-",
  }));
  console.table(rows);
}
