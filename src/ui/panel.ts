import { truncate, wrap } from "@oh-my-pi/pi-tui/text/width";
import { LineInput, readInput } from "./input.ts";
import type { CommandContext } from "../types.ts";

// All pages use the same editor-slot drawer, sized by the terminal, not by
// their content. Leave room for Pi's footer and shrink on small terminals.
export function panelHeight(terminalRows: number): number {
	return Math.max(1, Math.min(Math.max(1, terminalRows - 4), Math.max(20, Math.min(30, Math.floor(terminalRows / 2)))));
}

const safe = (text: string) => String(text).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ");
const wrapped = (text: string, width: number) => safe(text).split("\n").flatMap((line) => line ? wrap(line, width) : [""]);
type Theme = CommandContext["ui"]["theme"];

function frame(width: number, height: number, title: string, body: string[], footer: string[], theme: Theme): string[] {
	const inner = Math.max(1, width - 2);
	const border = theme.fg("muted", "─".repeat(inner));
	const lines = [border, theme.fg("accent", theme.bold(safe(title).replace(/\n/g, " ")))];
	const available = Math.max(0, height - 3 - footer.length);
	for (let i = 0; i < available; i++) lines.push(body[i] ?? "");
	lines.push(...footer, border);
	return lines.map((line) => ` ${truncate(line, inner)} `);
}

// Input and confirmation must not collapse the drawer into a different native
// dialog. They use the same bottom editor slot and height as the workbench.
export async function panelInput(ctx: CommandContext, title: string, placeholder = ""): Promise<string | undefined> {
	return ctx.ui.custom<string | undefined>((ui, theme, _kb, done) => {
		const input = new LineInput();
		return {
			render(width: number) {
				const inner = Math.max(1, width - 2);
				const height = panelHeight(ui.size().rows);
				const body = wrapped(placeholder, inner).map((line) => theme.fg("muted", line));
				return frame(width, height, title, body, ["> " + input.render(Math.max(1, inner - 2)), theme.fg("muted", "Enter confirm · Esc cancel")], theme);
			},
			handleInput(data: string) {
				const { key, text } = readInput(data);
				if (key === "escape" || key === "ctrl+c") { done(undefined); return; }
				if (key === "enter") { done(input.value); return; }
				input.handleInput(key, text);
				ui.requestRender();
			},
		};
	});
}

export async function panelConfirm(ctx: CommandContext, title: string, message: string): Promise<boolean> {
	return ctx.ui.custom<boolean>((ui, theme, _kb, done) => {
		let yes = false, scroll = 0, page = 10, maxScroll = 0;
		return {
			render(width: number) {
				const inner = Math.max(1, width - 2);
				const height = panelHeight(ui.size().rows);
				const body = wrapped(message, inner);
				page = Math.max(1, height - 5);
				maxScroll = Math.max(0, body.length - page);
				scroll = Math.min(scroll, maxScroll);
				const choice = yes ? `${theme.fg("accent", "[Yes]")}   No` : ` Yes   ${theme.fg("accent", "[No]")}`;
				const hint = `Space/←→ choose · Enter confirm${maxScroll ? " · PgUp/PgDn scroll" : ""} · Esc cancel`;
				return frame(width, height, title, body.slice(scroll, scroll + page), [choice, theme.fg("muted", hint)], theme);
			},
			handleInput(data: string) {
				const { key } = readInput(data);
				if (key === "escape" || key === "ctrl+c") { done(false); return; }
				if (key === "enter") { done(yes); return; }
				if (key === "left" || key === "up") yes = true;
				else if (key === "right" || key === "down") yes = false;
				else if (key === "tab" || key === "space") yes = !yes;
				else if (key === "pageUp") scroll = Math.max(0, scroll - page);
				else if (key === "pageDown") scroll = Math.min(maxScroll, scroll + page);
				else if (key === "home") scroll = 0;
				else if (key === "end") scroll = maxScroll;
				ui.requestRender();
			},
		};
	});
}
