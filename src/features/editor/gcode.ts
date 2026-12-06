import { StreamLanguage } from "@codemirror/language";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Tag, tags } from "@lezer/highlight";
import type { Text } from "@codemirror/state";

const blockNumber = Tag.define();
const gCommand = Tag.define();
const mCommand = Tag.define();

export const gcode = StreamLanguage.define({
  name: "G-code",
  startState: () => ({}),
  tokenTable: { blockNumber, gCommand, mCommand },
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^(?:;.*|\([^)]*(?:\)|$))/)) return "comment";
    if (stream.match(/^#(?:\d+|<[^>]*>)/)) return "variableName";
    if (stream.match(/^G\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)/i)) return "gCommand";
    if (stream.match(/^M\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)/i)) return "mCommand";
    if (stream.match(/^N\s*\d+/i)) return "blockNumber";
    if (stream.match(/^[OTHD]\s*\d+/i)) return "labelName";
    if (stream.match(/^[XYZIJKRFS]\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)/i)) return "number";
    stream.next();
    return null;
  },
  languageData: {
    commentTokens: { block: { open: "(", close: ")" } },
  },
});

export const gcodeColors = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.comment, color: "var(--muted)", fontStyle: "italic" },
  { tag: gCommand, class: "gcode-g-command" },
  { tag: mCommand, class: "gcode-m-command" },
  { tag: tags.labelName, color: "var(--warning)" },
  { tag: blockNumber, class: "gcode-block-number" },
  { tag: tags.number, color: "var(--syntax-number)" },
  { tag: tags.variableName, color: "var(--syntax-variable)" },
]));

export interface OutlineItem {
  line: number;
  kind: "program" | "block" | "tool" | "offset";
  code: string;
  comment: string;
}

export function programOutline(doc: Text): { items: OutlineItem[]; truncated: boolean } {
  const items: OutlineItem[] = [];
  const limit = Math.min(doc.lines, 100_000);
  for (let line = 1; line <= limit; line++) {
    const text = doc.line(line).text;
    const comment = (/\(([^)]*)\)|;(.*)/.exec(text)?.slice(1).find(Boolean) ?? "").trim();
    const code = text.replace(/\([^)]*(?:\)|$)|;.*/g, "").toUpperCase();
    for (const match of code.matchAll(/([ONT])\s*(\d+)(?![.\d])|G\s*(5[4-9](?:\.\d+)?)(?![.\d])/g)) {
      const letter = match[1];
      const kind = letter === "O" ? "program" : letter === "N" ? "block" : letter === "T" ? "tool" : "offset";
      items.push({ line, kind, code: letter ? letter + match[2] : "G" + match[3], comment });
      if (items.length === 1000) return { items, truncated: true };
    }
  }
  return { items, truncated: limit < doc.lines };
}
