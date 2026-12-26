import { readPrivateState, writePrivateState } from "./private-files.js";
import * as path from "node:path";
import * as os from "node:os";

export interface PointedConfig {
  apiBaseUrl: string;
  defaultFormat: "json" | "table";
  defaultOrg?: string;
}

const CONFIG_DIR = path.join(os.homedir(), ".pointed");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");

export const DEFAULT_API_ORIGIN = "https://app.usepointed.ai";

function apiOrigin(value: string): string {
  if (typeof value !== "string") throw new Error("Invalid Pointed API origin.");
  const raw = value.trim().replace(/\/$/, "");
  let url: URL;
  try { url = new URL(raw); }
  catch { throw new Error("Invalid Pointed API origin."); }
  const dev = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!dev && url.protocol !== "https:") || raw !== url.origin) {
    throw new Error("Use an HTTPS API origin without a path or credentials. HTTP is only allowed for loopback development.");
  }
  return url.origin;
}

const DEFAULT_CONFIG: PointedConfig = {
  apiBaseUrl: DEFAULT_API_ORIGIN,
  defaultFormat: "json",
};

export type ConfigKey = keyof PointedConfig;
const CONFIG_KEYS: ConfigKey[] = ["apiBaseUrl", "defaultFormat", "defaultOrg"];

export function loadConfig(): PointedConfig {
  const raw = readPrivateState(CONFIG_FILE);
  if (raw === null) return { ...DEFAULT_CONFIG };
  let parsed: Partial<PointedConfig>;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error("Invalid Pointed config.json. Check the file before trying again."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid Pointed config.json.");
  return { ...DEFAULT_CONFIG, ...parsed };
}

export function saveConfig(config: PointedConfig): void {
  writePrivateState(CONFIG_FILE, JSON.stringify(config, null, 2));
}

export function ensureConfigFile(): PointedConfig {
  const config = loadConfig();
  if (readPrivateState(CONFIG_FILE) === null) saveConfig(config);
  return config;
}

export function getConfigFilePath(): string {
  return CONFIG_FILE;
}

export function isConfigKey(value: string): value is ConfigKey {
  return CONFIG_KEYS.includes(value as ConfigKey);
}

export function setConfigValue(key: ConfigKey, rawValue: string): PointedConfig {
  const config = loadConfig();

  switch (key) {
    case "apiBaseUrl": {
      config.apiBaseUrl = apiOrigin(rawValue);
      break;
    }
    case "defaultFormat": {
      if (rawValue !== "json" && rawValue !== "table") {
        throw new Error("defaultFormat must be one of: json, table");
      }
      config.defaultFormat = rawValue;
      break;
    }
    case "defaultOrg": {
      const value = rawValue.trim();
      config.defaultOrg = value || undefined;
      break;
    }
  }

  saveConfig(config);
  return config;
}

export function unsetConfigValue(key: ConfigKey): PointedConfig {
  const config = loadConfig();

  switch (key) {
    case "apiBaseUrl":
      config.apiBaseUrl = DEFAULT_CONFIG.apiBaseUrl;
      break;
    case "defaultFormat":
      config.defaultFormat = DEFAULT_CONFIG.defaultFormat;
      break;
    case "defaultOrg":
      delete config.defaultOrg;
      break;
  }

  saveConfig(config);
  return config;
}

export function getApiBaseUrl(): string {
  const envUrl = process.env["POINTED_API_URL"];
  return apiOrigin(envUrl || loadConfig().apiBaseUrl);
}

export function getOutputFormat(): PointedConfig["defaultFormat"] {
  const envFormat = process.env["POINTED_OUTPUT_FORMAT"];
  if (envFormat === "json" || envFormat === "table") {
    return envFormat;
  }
  return loadConfig().defaultFormat;
}
