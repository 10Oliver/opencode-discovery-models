import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { DebugLogger } from "../types.js";

export const XDG_CACHE_HOME =
  process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");

export const CACHE_DIR = path.join(
  XDG_CACHE_HOME,
  "opencode",
  "model-discovery"
);

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function asPositiveNumber(
  value: unknown,
  fallback?: number
): number | undefined {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return n;
}

export function asNonNegativeNumber(
  value: unknown,
  fallback?: number
): number | undefined {
  if (
    value == null ||
    typeof value === "boolean" ||
    (typeof value === "string" && !value.trim())
  ) {
    return fallback;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

export function firstPositiveNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    const n = asPositiveNumber(value);
    if (n !== undefined) return n;
  }
  return undefined;
}

export function stripJsonCommentsAndTrailingCommas(text: string): string {
  // Elimina comentarios // y /* */ fuera de strings y comas finales (JSONC).
  const withoutComments = text.replace(
    /("(?:\\.|[^"\\])*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (match, str) => (str ? str : "")
  );
  return withoutComments.replace(/,\s*([}\]])/g, "$1");
}

export function readJsonFile<T = unknown>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(stripJsonCommentsAndTrailingCommas(raw)) as T;
  } catch {
    return null;
  }
}

export function resolveEnvReference(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  const envMatch = trimmed.match(/^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/);
  if (envMatch) {
    const resolved = process.env[envMatch[1]];
    return typeof resolved === "string" && resolved.length > 0
      ? resolved
      : null;
  }

  // Evita tratar placeholders sin resolver como API keys reales.
  if (/^\{[^}]+\}$/.test(trimmed)) return null;

  return trimmed;
}

export function deepMerge<T extends Record<string, unknown>>(
  base: T,
  override: Record<string, unknown>
): T {
  const out: Record<string, unknown> = { ...base };

  for (const [key, value] of Object.entries(override)) {
    if (isObject(value) && isObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = value;
    }
  }

  return out as T;
}

export function makeDebugLogger(
  enabled: boolean,
  scope: string
): DebugLogger {
  return (message: string) => {
    if (!enabled) return;
    console.error(`[model-discovery:${scope}] ${message}`);
  };
}
