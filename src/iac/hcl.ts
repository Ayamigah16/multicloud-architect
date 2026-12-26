/**
 * Minimal HCL helpers: safe literal quoting and a formatter that reproduces `terraform fmt`.
 *
 * Generators write near-literal HCL templates; `formatHcl` then normalises indentation and
 * aligns `=` exactly as `terraform fmt` does (verified against Terraform 1.16):
 *  - each line that opens brackets indents following lines by ONE level, however many brackets
 *    it opens (`jsonencode({` indents its contents once);
 *  - runs of consecutive single-line attributes align their `=`; a multi-line attribute value,
 *    a comment, a blank line or a nested block ends the run.
 */

/** Quotes a value as an HCL string literal, neutralising template sequences. */
export function str(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, '\\n')
    .replace(/\t/g, '\\t')
    // Function replacers: in a replacement *string*, "$$" collapses to a single "$".
    .replace(/\$\{/g, () => '$${')
    .replace(/%\{/g, () => '%%{');
  return `"${escaped}"`;
}

/** Sanitises text into a lowercase, hyphenated resource name prefix. */
export function slug(value: string, max = 24): string {
  const s = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return /^[a-z]/.test(s) ? s : `app-${s}`.slice(0, max).replace(/-+$/g, '') || 'app';
}

/** Inline HCL list of string literals. */
export function strList(values: readonly string[]): string {
  return `[${values.map(str).join(', ')}]`;
}

/** Inline HCL object of string values: `{ key = "value", ... }` (keys quoted when needed). */
export function strMap(values: Record<string, string>): string {
  const entries = Object.entries(values).map(([k, v]) => `${/^[A-Za-z_][A-Za-z0-9_-]*$/.test(k) ? k : str(k)} = ${str(v)}`);
  return `{ ${entries.join(', ')} }`;
}

interface Scan {
  /** Bracket characters outside strings/comments, in order. */
  brackets: string;
  /** True when the line is only a comment. */
  comment: boolean;
}

/** Finds structural brackets on a line, skipping string literals (incl. interpolations) and comments. */
function scan(line: string): Scan {
  let brackets = '';
  let i = 0;
  const t = line.trim();
  const comment = t.startsWith('#') || t.startsWith('//');
  while (i < line.length) {
    const c = line[i]!;
    if (c === '#' || (c === '/' && line[i + 1] === '/')) break;
    if (c === '"') {
      // Skip the string; interpolations inside are balanced and not structural.
      i++;
      let depth = 0;
      while (i < line.length) {
        const s = line[i]!;
        if (s === '\\') {
          i += 2;
          continue;
        }
        if ((s === '$' || s === '%') && line[i + 1] === '{') {
          depth++;
          i += 2;
          continue;
        }
        if (s === '}' && depth > 0) {
          depth--;
          i++;
          continue;
        }
        if (s === '"' && depth === 0) break;
        i++;
      }
      i++;
      continue;
    }
    if ('{[('.includes(c) || '}])'.includes(c)) brackets += c;
    i++;
  }
  return { brackets, comment };
}

const ATTR = /^((?:"[^"]*"|[A-Za-z_][\w-]*))\s*=\s*(?!=)(.*)$/;

/** Formats HCL text the way `terraform fmt` would (for the constructs our generators emit). */
export function formatHcl(text: string): string {
  const raw = text.replace(/\t/g, '  ').split('\n');
  // Pass 1: indentation, with blank-line hygiene. Each stack entry is one indent level holding
  // every bracket opened on the line that created it.
  const stack: { count: number; line: number }[] = [];
  const lines: { text: string; indent: number; attr: RegExpMatchArray | null; multiline: boolean }[] = [];
  const close = () => {
    const top = stack[stack.length - 1];
    if (!top) return;
    top.count--;
    if (top.count === 0) stack.pop();
  };
  raw.forEach((line, lineNo) => {
    const t = line.trim();
    if (!t) {
      const prev = lines[lines.length - 1];
      // Collapse repeated blanks and drop blanks directly after an opening bracket.
      if (prev && prev.text !== '' && !/[{[(]$/.test(prev.text)) lines.push({ text: '', indent: 0, attr: null, multiline: false });
      return;
    }
    const { brackets, comment } = scan(t);
    // Closers at the very start of the line dedent the line itself.
    const lead = comment ? 0 : (t.match(/^[}\])]+/)?.[0].length ?? 0);
    for (let k = 0; k < lead; k++) close();
    if (lead > 0 && lines.length && lines[lines.length - 1]!.text === '') lines.pop();
    const indent = stack.length;
    for (const b of brackets.slice(lead)) {
      if ('{[('.includes(b)) {
        const top = stack[stack.length - 1];
        if (top && top.line === lineNo) top.count++;
        else stack.push({ count: 1, line: lineNo });
      } else close();
    }
    const attr = comment ? null : t.match(ATTR);
    lines.push({ text: t, indent, attr, multiline: stack.length > indent });
  });
  while (lines.length && lines[lines.length - 1]!.text === '') lines.pop();

  // Pass 2: align runs of single-line attributes.
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i]!;
    if (l.attr && !l.multiline) {
      let j = i;
      while (j < lines.length && lines[j]!.attr && !lines[j]!.multiline && lines[j]!.indent === l.indent) j++;
      const width = Math.max(...lines.slice(i, j).map((x) => x.attr![1]!.length));
      for (const x of lines.slice(i, j)) {
        out.push(`${'  '.repeat(x.indent)}${x.attr![1]!.padEnd(width)} = ${x.attr![2]}`);
      }
      i = j;
      continue;
    }
    if (l.attr) out.push(`${'  '.repeat(l.indent)}${l.attr[1]} = ${l.attr[2]}`);
    else out.push(l.text ? `${'  '.repeat(l.indent)}${l.text}` : '');
    i++;
  }
  return `${out.join('\n')}\n`;
}
