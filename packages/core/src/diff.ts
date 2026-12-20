export interface DiffLine {
  /** Line number in the new file (for added lines) or in the old file (for removed lines). */
  line: number;
  text: string;
}

export interface ParsedPatch {
  added: DiffLine[];
  removed: DiffLine[];
  /** Unchanged lines around the changes plus hunk headings (enclosing function names). */
  context: string[];
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

/** Extracts added/removed lines with line numbers from a unified diff. */
export function parsePatch(patch: string): ParsedPatch {
  const added: DiffLine[] = [];
  const removed: DiffLine[] = [];
  const context: string[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const raw of patch.split('\n')) {
    const hunk = HUNK.exec(raw);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      if (hunk[3]) context.push(hunk[3]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith('diff --git')) {
      inHunk = false;
      continue;
    }
    if (raw.startsWith('+')) {
      added.push({ line: newLine++, text: raw.slice(1) });
    } else if (raw.startsWith('-')) {
      removed.push({ line: oldLine++, text: raw.slice(1) });
    } else if (raw.startsWith(' ')) {
      context.push(raw.slice(1));
      oldLine++;
      newLine++;
    }
  }
  return { added, removed, context };
}
