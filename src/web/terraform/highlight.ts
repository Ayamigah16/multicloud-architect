/**
 * Small syntax highlighter for HCL (and plain fallback for other files). Every character of input
 * is HTML-escaped before being wrapped in spans, so the output is safe to inject even though the
 * generated code contains user-supplied text such as the project name.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const span = (cls: string, text: string) => `<span class="tk-${cls}">${esc(text)}</span>`;

const BLOCK_KEYWORDS = new Set(['resource', 'data', 'variable', 'output', 'locals', 'module', 'provider', 'terraform', 'ephemeral', 'moved', 'import', 'check']);
const NESTED_KEYWORDS = new Set(['dynamic', 'content', 'for', 'in', 'if', 'for_each', 'count', 'depends_on', 'lifecycle']);
const LITERALS = new Set(['true', 'false', 'null']);
const REFERENCES = /^(var|local|data|module|each|count|path|self|terraform)\./;

/** Highlights one string literal, marking ${...} interpolations. */
function stringToken(s: string): string {
  let out = '';
  let i = 0;
  let buf = '';
  const flush = () => {
    if (buf) out += span('str', buf);
    buf = '';
  };
  while (i < s.length) {
    if (s[i] === '$' && s[i + 1] === '$' && s[i + 2] === '{') {
      buf += '$${';
      i += 3;
      continue;
    }
    if (s[i] === '$' && s[i + 1] === '{') {
      flush();
      let depth = 1;
      let j = i + 2;
      while (j < s.length && depth > 0) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
        j++;
      }
      out += span('interp', s.slice(i, j));
      i = j;
      continue;
    }
    buf += s[i];
    i++;
  }
  flush();
  return out;
}

function highlightHclLine(line: string): string {
  let out = '';
  let i = 0;
  const trimmed = line.trimStart();
  const firstWord = trimmed.match(/^[A-Za-z_][\w-]*/)?.[0];
  const isAttrLine = /^\s*("[^"]*"|[A-Za-z_][\w-]*)\s*=(?!=)/.test(line);
  let first = true;
  while (i < line.length) {
    const c = line[i]!;
    const rest = line.slice(i);
    if (c === '#' || rest.startsWith('//')) {
      out += span('comment', rest);
      break;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === '\\' ? 2 : 1;
      out += stringToken(line.slice(i, j + 1));
      i = j + 1;
      first = false;
      continue;
    }
    const num = rest.match(/^-?\d+(\.\d+)?/);
    if (num && !/[\w.]/.test(line[i - 1] ?? '')) {
      out += span('num', num[0]);
      i += num[0].length;
      first = false;
      continue;
    }
    const word = rest.match(/^[A-Za-z_][\w-]*(\.[\w*\[\]-]+)*/);
    if (word) {
      const w = word[0];
      if (first && isAttrLine) out += span('attr', w);
      else if (first && firstWord && BLOCK_KEYWORDS.has(w)) out += span('kw', w);
      else if (first && !isAttrLine && /\{\s*$/.test(line)) out += span('block', w);
      else if (LITERALS.has(w)) out += span('lit', w);
      else if (NESTED_KEYWORDS.has(w)) out += span('kw', w);
      else if (REFERENCES.test(w) || /^[a-z]+_[a-z0-9_]+\.[a-z0-9_]+/.test(w)) out += span('ref', w);
      else if (/^[a-z_]+$/.test(w) && line[i + w.length] === '(') out += span('fn', w);
      else out += esc(w);
      i += w.length;
      first = false;
      continue;
    }
    out += esc(c);
    if (!/\s/.test(c)) first = false;
    i++;
  }
  return out;
}

function highlightMarkdownLine(line: string): string {
  if (/^#{1,6} /.test(line)) return span('kw', line);
  if (/^```/.test(line)) return span('comment', line);
  if (/^\|/.test(line)) return span('attr', line);
  return esc(line).replace(/`([^`]+)`/g, '<span class="tk-str">`$1`</span>');
}

/** Returns highlighted HTML lines for a file, chosen by extension. */
export function highlight(path: string, content: string): string[] {
  const lines = content.replace(/\n$/, '').split('\n');
  if (path.endsWith('.tf') || path.endsWith('.tfvars') || path.endsWith('.tfvars.example')) return lines.map(highlightHclLine);
  if (path.endsWith('.md')) return lines.map(highlightMarkdownLine);
  return lines.map((l) => (/^\s*#/.test(l) ? span('comment', l) : esc(l)));
}
