import type { Text } from "@codemirror/state";

export interface ToolDimensions {
  diameterMm?: number;
  stickoutMm?: number;
}
export type ProgramToolDimensions = Record<number, ToolDimensions>;

interface ProgramTool {
  position: number;
  name: string;
}

// Accept a tool list in comments and a description on the same line as a T word.
const descriptor = /^T\s*(\d+)(?![\d.])(?:\s*[NM]\s*\d+)*\s*[-:=]?\s*(.*)$/i;
const comment = /\(([^)]*)(?:\)|$)|;([^\r\n]*)/g;
const toolWord = /(?<![\p{L}_])T\s*(\d+)(?![\d.])/giu;

export function programTools(doc: Text): ProgramTool[] {
  const tools = new Map<number, ProgramTool>();

  function add(number: string, name = "") {
    const position = Number(number);
    if (position > 0xffffffff) return;
    const old = tools.get(position);
    if (!old || (!old.name && name)) tools.set(position, { position, name: name.trim() });
  }

  for (const chunk of doc.iterLines()) {
    const notes = Array.from(chunk.matchAll(comment), (match) => (match[1] ?? match[2]).trim());
    const code = chunk.replace(comment, " ");
    const leading = descriptor.exec(code.trim().replace(/^\/?\s*(?:N\s*\d+\s*)?/i, ""));
    const plainName = leading?.[2].trim() ?? "";
    const hasPlainName = /^\p{L}{2,}/u.test(plainName);

    for (const note of notes) {
      const match = descriptor.exec(note);
      if (match) add(match[1], match[2]);
    }
    if (hasPlainName && leading) {
      add(leading[1], plainName);
      continue;
    }
    const words = Array.from(code.matchAll(toolWord));
    for (const [index, word] of words.entries()) {
      const name = index === 0 ? notes.find((note) => /\p{L}/u.test(note) && !descriptor.test(note)) : undefined;
      add(word[1], name);
    }
  }

  return Array.from(tools.values()).sort((a, b) => a.position - b.position);
}

export function toolDimension(raw: string): number | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  if (!/^\d+(?:[.,]\d+)?$|^[.,]\d+$/.test(value)) return NaN;
  const mm = Number(value.replace(",", "."));
  return mm > 0 && mm <= 100_000 ? mm : NaN;
}
