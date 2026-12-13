// A small Markdown renderer for the article preview. The article comes from a model, so it is
// untrusted: every character is escaped first and only the constructs below become markup. Raw
// HTML in the article is shown as text, and links keep only http(s), relative and fragment URLs.

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;"
};

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** A URL that is safe in `href`: http(s), relative to the site, or a fragment. */
function safeUrl(escapedUrl: string): string | undefined {
  const url = escapedUrl.trim();
  if (/^https?:\/\//i.test(url) || /^(\/(?!\/)|#|\.\.?\/)/.test(url)) return url;
  return undefined;
}

function inline(text: string): string {
  // Code spans and links become placeholders first, so emphasis never reaches into them.
  const tokens: string[] = [];
  const hold = (html: string): string => `\uE000${tokens.push(html) - 1}\uE000`;

  let html = text
    .replace(/\uE000/g, "")
    .replace(/`([^`]+)`/g, (_m, code: string) => hold(`<code>${escapeHtml(code)}</code>`));
  html = escapeHtml(html);
  html = html.replace(
    // The label may hold escaped brackets or one level of brackets: a citation is `[[1]](url)`.
    /(!?)\[((?:\\.|\[[^\]]*\]|[^\]\\])*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g,
    (_m, bang: string, raw: string, url: string) => {
      const label = raw.replace(/\\([[\]\\])/g, "$1");
      const text = bang ? `[image: ${label}]` : label;
      const href = safeUrl(url);
      return href
        ? hold(`<a href="${href}" rel="noopener noreferrer" target="_blank">${text}</a>`)
        : text;
    }
  );
  html = html.replace(
    /\*\*([^*]+)\*\*|__([^_]+)__/g,
    (_m, a?: string, b?: string) => `<strong>${a ?? b}</strong>`
  );
  html = html.replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\*)/g, "$1<em>$2</em>");
  html = html.replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, "$1<em>$2</em>");
  return html.replace(/\uE000(\d+)\uE000/g, (_m, index: string) => tokens[Number(index)]!);
}

const isTableSeparator = (line: string): boolean =>
  /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

const tableCells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

/** Renders Markdown to HTML in which only known, escaped markup appears. */
export function renderMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];

  const flush = (): void => {
    if (paragraph.length > 0) {
      out.push(`<p>${inline(paragraph.join(" "))}</p>`);
      paragraph = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;

    const fence = /^\s*(```|~~~)\s*([\w-]*)\s*$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(fence[1]!)) code.push(lines[i++]!);
      const language = fence[2] ? ` class="language-${escapeHtml(fence[2])}"` : "";
      out.push(`<pre><code${language}>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }

    // An HTML comment on its own line (the finishing marker, ADR-064) is invisible, as on the blog.
    if (!line.trim() || /^\s*<!--.*-->\s*$/.test(line)) {
      flush();
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.push("<hr>");
      continue;
    }

    if (/^\s*>/.test(line)) {
      flush();
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!))
        quoted.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      i--;
      out.push(`<blockquote>${renderMarkdown(quoted.join("\n"))}</blockquote>`);
      continue;
    }

    const listMatch = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
    if (listMatch) {
      flush();
      const ordered = /\d/.test(listMatch[1]!);
      const pattern = ordered ? /^\s*\d+[.)]\s+(.*)$/ : /^\s*[-*+]\s+(.*)$/;
      const items: string[] = [];
      while (i < lines.length) {
        const item = pattern.exec(lines[i]!);
        if (item) {
          items.push(item[1]!);
        } else if (/^\s{2,}\S/.test(lines[i]!) && items.length > 0) {
          items[items.length - 1] += ` ${lines[i]!.trim()}`;
        } else {
          break;
        }
        i++;
      }
      i--;
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</${tag}>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      flush();
      const header = tableCells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim())
        rows.push(tableCells(lines[i++]!));
      i--;
      out.push(
        `<table><thead><tr>${header.map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead>` +
          `<tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table>`
      );
      continue;
    }

    paragraph.push(line.trim());
  }
  flush();
  return out.join("\n");
}
