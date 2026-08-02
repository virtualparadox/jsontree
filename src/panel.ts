/**
 * The details panel: what the selected row is, and where it sits.
 *
 * "What is it" is only half of an answer. The context block underneath is the
 * other half: which container it is in, its position among its siblings, how
 * deep it is, and how often its key name occurs in the document. A row that
 * cannot have one of those, the root has no parent, a container has no
 * character count, hides that line rather than printing a dash into it.
 */
import { $, nf } from "./dom";
import type { Kind } from "./protocol";

export interface Inspected {
  path: string;
  preview: string;
  kind: Kind;
  size: number;
  /** path of the containing node, empty at the root */
  parent: string;
  /** 1-based position among siblings; 0 at the root */
  pos: number;
  /** how many siblings there are; 0 at the root */
  siblings: number;
  depth: number;
  /** times this key name occurs in the document; -1 when not counted */
  keyUses: number;
}

/** Shows or hides a context line, and fills it when there is something to fill. */
function row(id: string, show: boolean, text: string): void {
  $(id + "Row").hidden = !show;
  if (show) $(id).textContent = text;
}

export function paintInspector(m: Inspected): void {
  $("railPathText").textContent = m.path;
  $("statusPath").textContent = m.path;
  $("railKind").textContent = m.kind.toUpperCase();
  const chars = m.size ? `${nf(m.size)} chars` : "";
  $("railSize").textContent = chars;
  $("railPreview").textContent = m.preview || "(empty)";

  $("ctx").hidden = false;
  row("ctxParent", m.parent !== "", m.parent);
  row("ctxPos", m.siblings > 0, `${nf(m.pos)} of ${nf(m.siblings)}`);
  row("ctxDepth", true, String(m.depth));
  row("ctxLen", m.size > 0, chars);
  row("ctxUses", m.keyUses >= 0, `${nf(m.keyUses)}× in file`);
}

/** Back to "nothing selected", which is where a reset and a fresh load land. */
export function clearInspector(): void {
  $("statusPath").textContent = "";
  $("railKind").textContent = "";
  $("railSize").textContent = "";
  $("railPathText").textContent = "$";
  $("railPreview").textContent = "Select a row in the tree.";
  $("ctx").hidden = true;
}
