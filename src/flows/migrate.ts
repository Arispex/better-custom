import { ensureCustomId, importLegacyProviders, loadModelsConfig, readLegacyProviders } from "../config.ts";
import type { CommandContext } from "../types.ts";
import { pickMany } from "../ui/select.ts";
import { panelConfirm } from "../ui/panel.ts";

export async function migrateLegacyFlow(ctx: CommandContext): Promise<void> {
	let legacy;
	try {
		const providers = loadModelsConfig().providers ?? {};
		legacy = readLegacyProviders().filter(({ id }) => !Object.hasOwn(providers, ensureCustomId(id)));
	} catch {
		ctx.ui.notify("Could not read the OMP models file or the provider store.", "error");
		return;
	}
	if (legacy.length === 0) {
		ctx.ui.notify("No new providers to copy from the OMP models file.", "info");
		return;
	}

	const picked = await pickMany(
		ctx,
		"Copy providers from the OMP models file",
		legacy.map((entry) => {
			const models = Array.isArray(entry.provider?.models) ? entry.provider.models.length : 0;
			const endpoint = typeof entry.provider?.baseUrl === "string" ? entry.provider.baseUrl : "(no baseUrl)";
			return {
				value: entry.id,
				label: entry.id,
				description: `${endpoint} • ${models} model${models === 1 ? "" : "s"}${entry.apiKey ? " • has key" : ""}`,
			};
		}),
	);
	if (!picked || picked.length === 0) return;

	const target = (id: string) => ensureCustomId(id);
	const confirmed = await panelConfirm(ctx,
		"Copy providers?",
		`Copy ${picked.length} provider${picked.length === 1 ? "" : "s"} into this extension's own store:\n` +
			`${picked.map((id) => `- ${id} → ${target(id)}`).join("\n")}\n\n` +
			"The original providers in the OMP models file remain available under their current IDs.",
	);
	if (!confirmed) return;

	let result: { imported: string[]; skipped: string[] };
	try {
		result = importLegacyProviders(picked);
	} catch (error) {
		ctx.ui.notify(`Import failed: ${error instanceof Error ? error.message : String(error)}`, "error");
		return;
	}

	if (result.imported.length > 0) {
		ctx.ui.notify(`Imported ${result.imported.length} provider${result.imported.length === 1 ? "" : "s"}: ${result.imported.join(", ")}`, "info");
	}
	if (result.skipped.length > 0) {
		ctx.ui.notify(`Skipped (unavailable or already imported): ${result.skipped.join(", ")}`, "warning");
	}
}
