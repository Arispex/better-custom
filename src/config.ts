import { getAgentDir } from "@oh-my-pi/pi-coding-agent";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ModelsConfig } from "./types.ts";

// This extension keeps its own store instead of writing into pi's models.json:
//   custom-providers.json       this extension's providers (never pi's file)
//   custom-providers-auth.json  their API keys (never pi's auth.json)
// At load time every provider here is injected into pi with
// pi.registerProvider(), so it shows up in /model exactly like a native one
// while the files stay separate.
export const AGENT_DIR = getAgentDir();
export const STORE_PATH = join(AGENT_DIR, "custom-providers.json");
export const STORE_AUTH_PATH = join(AGENT_DIR, "custom-providers-auth.json");
// Old OMP plugin versions wrote to the agent's native models file.
const NATIVE_MODELS_FILES = ["models.yml", "models.yaml", "models.json"];

// Every custom provider id carries this prefix. It is the visible marker that
// separates our providers from pi's built-ins in /model and /login, and it
// makes an id collision with a built-in provider impossible. A dot rather than
// a slash: pi parses model references as "provider/model" splitting at the
// FIRST slash, so a slash inside a provider id cannot be referenced at all
// (verified against pi's resolveModelReference).
export const CUSTOM_PREFIX = "custom.";
// Prefixes older versions wrote. Accepted on input and renamed in the store.
const LEGACY_PREFIXES = ["custom-"];

export function isCustomId(id: string): boolean {
	return id.startsWith(CUSTOM_PREFIX);
}

// Normalize any user/legacy id into our namespace: "Ustc Relay" -> "custom.ustc-relay".
// An id already carrying a known prefix (custom. or the legacy custom-) keeps
// its marker stripped and re-added, so both spellings land on the same id.
export function ensureCustomId(id: string): string {
	let trimmed = id.trim();
	if (isCustomId(trimmed)) trimmed = trimmed.slice(CUSTOM_PREFIX.length);
	for (const legacy of LEGACY_PREFIXES) {
		if (trimmed.startsWith(legacy)) trimmed = trimmed.slice(legacy.length);
	}
	return `${CUSTOM_PREFIX}${trimmed}`;
}

function ensureConfigDir() {
	mkdirSync(dirname(STORE_PATH), { recursive: true });
}

// Fired after every store/auth write so the caller can re-register the
// providers with pi. Set from index.ts (keeps this module host-agnostic).
let saveListener: (() => void) | undefined;
export function onStoreSaved(listener: () => void): void {
	saveListener = listener;
}

type AuthFile = Record<string, any>;

export function loadAuthFile(): AuthFile {
	if (!existsSync(STORE_AUTH_PATH)) return {};
	const raw = readFileSync(STORE_AUTH_PATH, "utf8").trim();
	if (!raw) return {};
	const parsed = JSON.parse(raw);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`${STORE_AUTH_PATH} must be an object`);
	}
	return parsed;
}

function saveAuthFile(auth: AuthFile) {
	mkdirSync(dirname(STORE_AUTH_PATH), { recursive: true });
	writeFileSync(STORE_AUTH_PATH, `${JSON.stringify(auth, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	saveListener?.();
}

// The store's key for a provider: our auth file first, then a legacy inline
// apiKey left over from an import.
export function storedApiKey(providerId: string, provider: any): string | undefined {
	try {
		const entry = loadAuthFile()[providerId];
		if (entry && typeof entry === "object" && typeof entry.key === "string" && entry.key) {
			return entry.key;
		}
	} catch {
		// Unreadable auth store — fall back to the inline key below.
	}
	const inline = typeof provider?.apiKey === "string" ? provider.apiKey : "";
	return inline || undefined;
}

export function saveProviderApiKey(providerId: string, serializedKey: string) {
	const auth = loadAuthFile();
	auth[providerId] = { type: "api_key", key: serializedKey };
	saveAuthFile(auth);
}

export function removeProviderApiKey(providerId: string) {
	let auth: AuthFile;
	try {
		auth = loadAuthFile();
	} catch {
		return;
	}
	if (!(providerId in auth)) return;
	delete auth[providerId];
	saveAuthFile(auth);
}

export function renameProviderApiKey(oldId: string, newId: string) {
	let auth: AuthFile;
	try {
		auth = loadAuthFile();
	} catch {
		return;
	}
	if (!(oldId in auth)) return;
	if (!(newId in auth)) auth[newId] = auth[oldId];
	delete auth[oldId];
	saveAuthFile(auth);
}

// Rename ids written with an older marker (custom-foo -> custom.foo) in both
// files. Called once at load, before the first registration. Returns true when
// anything changed.
export function normalizeStoreIds(): boolean {
	let store: ModelsConfig;
	try {
		store = loadModelsConfig();
	} catch {
		return false;
	}
	const providers = store.providers ?? {};
	const renames: Array<[string, string]> = [];
	for (const id of Object.keys(providers)) {
		if (isCustomId(id)) continue;
		const renamed = ensureCustomId(id);
		if (renamed === id || providers[renamed]) continue;
		renames.push([id, renamed]);
	}
	if (renames.length === 0) return false;

	const rebuilt: Record<string, any> = {};
	for (const [id, provider] of Object.entries(providers)) {
		const hit = renames.find(([old]) => old === id);
		rebuilt[hit ? hit[1] : id] = provider;
	}
	store.providers = rebuilt;
	writeFileSync(STORE_PATH, `${JSON.stringify(store, null, 2).trimEnd()}\n`, "utf8");

	try {
		const auth = loadAuthFile();
		let authChanged = false;
		for (const [old, renamed] of renames) {
			if (!(old in auth) || renamed in auth) continue;
			auth[renamed] = auth[old];
			delete auth[old];
			authChanged = true;
		}
		if (authChanged) writeFileSync(STORE_AUTH_PATH, `${JSON.stringify(auth, null, 2).trimEnd()}\n`, "utf8");
	} catch {
		// Keys stay under the old id; the provider still registers, pi just
		// reports the missing credential and the user can re-enter it.
	}
	return true;
}

// Move inline apiKeys into our auth file and strip them from the provider, so
// keys and declarations never share a file. auth is written BEFORE the store so
// a failed write never strands a key.
function migrateInlineApiKeys(config: ModelsConfig) {
	const providers = config.providers ?? {};
	const inline: Array<[string, string]> = [];
	for (const [id, provider] of Object.entries(providers)) {
		const key = (provider as any)?.apiKey;
		if (typeof key === "string" && key) inline.push([id, key]);
	}
	if (inline.length === 0) return;

	const auth = loadAuthFile();
	for (const [id, key] of inline) {
		if (!(id in auth)) auth[id] = { type: "api_key", key };
	}
	saveAuthFile(auth);
	for (const [id] of inline) {
		delete (providers[id] as any).apiKey;
	}
}

export function loadModelsConfig(): ModelsConfig {
	ensureConfigDir();
	if (!existsSync(STORE_PATH)) {
		return { providers: {} };
	}
	const raw = readFileSync(STORE_PATH, "utf8").trim();
	if (!raw) return { providers: {} };

	let parsed: ModelsConfig;
	try {
		parsed = JSON.parse(raw) as ModelsConfig;
	} catch (error) {
		throw new Error(`${STORE_PATH} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`${STORE_PATH} must be an object`);
	}
	if (!parsed.providers || typeof parsed.providers !== "object") {
		parsed.providers = {};
	}
	return parsed;
}

export function saveModelsConfig(config: ModelsConfig) {
	ensureConfigDir();
	migrateInlineApiKeys(config);
	writeFileSync(STORE_PATH, `${JSON.stringify(config, null, 2).trimEnd()}\n`, "utf8");
	saveListener?.();
}

type LegacyProvider = { id: string; provider: Record<string, unknown>; apiKey: string };

function object(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readLegacyProviders(): LegacyProvider[] {
	const source = NATIVE_MODELS_FILES.map((name) => join(AGENT_DIR, name)).find(existsSync);
	if (!source) return [];
	const config: unknown = Bun.YAML.parse(readFileSync(source, "utf8"));
	if (!object(config) || !object(config.providers)) return [];

	const result: LegacyProvider[] = [];
	for (const [id, provider] of Object.entries(config.providers)) {
		if (!object(provider) || typeof provider.baseUrl !== "string" || !provider.baseUrl ||
			!Array.isArray(provider.models) || !provider.models.length ||
			ensureCustomId(id) === CUSTOM_PREFIX || id.includes("/")) continue;
		if (!provider.models.every((model) =>
			(typeof model === "string" && !!model.trim()) ||
			(object(model) && typeof model.id === "string" && !!model.id.trim()))) continue;
		if (typeof provider.api !== "string" &&
			!provider.models.every((model) => object(model) && typeof model.api === "string")) continue;

		let apiKey: string;
		if (typeof provider.apiKey === "string" && provider.apiKey) apiKey = provider.apiKey;
		else if (provider.auth === "none") apiKey = provider.api === "ollama" ? "ollama" : "dummy";
		else continue;
		result.push({ id, provider, apiKey });
	}
	return result.sort((a, b) => a.id.localeCompare(b.id));
}

// Leave the original OMP declarations and authentication alone. The imported
// copy has the extension's own provider ID, store and authentication.
export function importLegacyProviders(ids: string[]): { imported: string[]; skipped: string[] } {
	const store = loadModelsConfig();
	store.providers ||= {};
	const auth = loadAuthFile();
	const legacy = new Map(readLegacyProviders().map((entry) => [entry.id, entry]));
	const imported: string[] = [];
	const skipped: string[] = [];

	for (const id of new Set(ids)) {
		const entry = legacy.get(id);
		const newId = ensureCustomId(id);
		if (!entry || Object.hasOwn(store.providers, newId)) {
			skipped.push(id);
			continue;
		}
		const { apiKey: _inlineKey, ...provider } = entry.provider;
		store.providers[newId] = provider;
		if (!Object.hasOwn(auth, newId)) auth[newId] = { type: "api_key", key: entry.apiKey };
		imported.push(newId);
	}
	if (!imported.length) return { imported, skipped };

	// Save credentials before exposing the new declarations to the registry.
	saveAuthFile(auth);
	saveModelsConfig(store);
	return { imported, skipped };
}
