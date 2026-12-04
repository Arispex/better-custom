import { decodeKey } from "@oh-my-pi/pi-tui/driver/input/keys";
import { nextBoundary, previousBoundary, wordEndAfter, wordStartBefore } from "@oh-my-pi/pi-tui/term/widgets/editor";
import { sliceColumns, truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";

function singleLine(text: string): string {
	return text.replace(/[\t\r\n]+/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}

// OMP's rows views receive raw key sequences and bracketed paste.
export function readInput(data: string): { key?: string; text?: string } {
	if (data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~")) {
		return { text: singleLine(data.slice(6, -6)) };
	}
	const event = decodeKey(data, { kitty: false, backspaceIsCtrl: false });
	if (event) {
		return event.kind === "release" ? {} : { key: event.id, text: event.text };
	}
	return /^[^\x00-\x1f\x7f-\x9f]+$/u.test(data) ? { text: data } : {};
}

/** Editable single-line field drawn inside the workbench's OMP rows. */
export class LineInput {
	#value: string;
	#cursor: number;

	constructor(value = "", private readonly placeholder = "", private readonly stylePlaceholder = (text: string) => text) {
		this.#value = singleLine(value);
		this.#cursor = this.#value.length;
	}

	get value(): string {
		return this.#value;
	}

	clear(): void {
		this.#value = "";
		this.#cursor = 0;
	}

	handleInput(key?: string, text?: string): void {
		const value = this.#value;
		const cursor = this.#cursor;
		if (text) {
			this.#replace(cursor, cursor, text);
			return;
		}

		switch (key) {
			case "left": case "ctrl+b": this.#cursor = previousBoundary(value, cursor); break;
			case "right": case "ctrl+f": this.#cursor = nextBoundary(value, cursor); break;
			case "alt+left": case "ctrl+left": case "alt+b": this.#cursor = wordStartBefore(value, cursor); break;
			case "alt+right": case "ctrl+right": case "alt+f": this.#cursor = wordEndAfter(value, cursor); break;
			case "home": case "ctrl+a": this.#cursor = 0; break;
			case "end": case "ctrl+e": this.#cursor = value.length; break;
			case "backspace": case "ctrl+h": this.#replace(previousBoundary(value, cursor), cursor); break;
			case "delete": case "ctrl+d": this.#replace(cursor, nextBoundary(value, cursor)); break;
			case "alt+backspace": case "ctrl+w": this.#replace(wordStartBefore(value, cursor), cursor); break;
			case "alt+d": this.#replace(cursor, wordEndAfter(value, cursor)); break;
			case "ctrl+u": this.#replace(0, cursor); break;
			case "ctrl+k": this.#replace(cursor, value.length); break;
		}
	}

	render(width: number): string {
		const before = this.#value.slice(0, this.#cursor);
		const next = nextBoundary(this.#value, this.#cursor);
		const caret = this.#value.slice(this.#cursor, next) || " ";
		const after = this.#value.slice(next);
		const offset = Math.max(0, visibleWidth(before) + visibleWidth(caret) - width);
		const line = sliceColumns(before + "\x1b[7m" + caret + "\x1b[27m" + after, offset, offset + width);
		if (this.#value || !this.placeholder || width <= 1) return line;
		return line + this.stylePlaceholder(truncate(this.placeholder, width - 1));
	}

	#replace(from: number, to: number, text = ""): void {
		this.#value = this.#value.slice(0, from) + text + this.#value.slice(to);
		this.#cursor = from + text.length;
	}
}
