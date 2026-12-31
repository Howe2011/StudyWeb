import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { isLikelyCurrency, renderKatexToHtml } from '../../lib/latexRenderer';

interface AssistantMarkdownProps {
  content: string;
}

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'math'; latex: string }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'table'; headers: string[]; aligns: Array<'left' | 'center' | 'right'>; rows: string[][] }
  | { type: 'paragraph'; text: string };

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def',
  'default', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'from', 'function', 'if', 'import', 'in', 'interface', 'let', 'new', 'none', 'null',
  'return', 'self', 'static', 'switch', 'this', 'throw', 'true', 'try', 'type',
  'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield', 'select', 'where',
  'insert', 'update', 'delete', 'join', 'order', 'group', 'limit', 'as', 'and', 'or',
  'not', 'lambda', 'pass', 'raise', 'print', 'public', 'private', 'protected',
]);

function highlightCodeLine(line: string, lang: string, lineKey: string): React.ReactNode[] {
  const lowerLang = lang.toLowerCase();
  const isHashComment = lowerLang === 'py' || lowerLang === 'python' || lowerLang === 'bash' || lowerLang === 'sh' || lowerLang === 'yaml' || lowerLang === 'yml';
  const isSql = lowerLang === 'sql';

  const commentIdx = isHashComment
    ? line.indexOf('#')
    : isSql
      ? line.indexOf('--')
      : line.indexOf('//');

  // Avoid cutting inside URLs like https://
  const validCommentIdx =
    commentIdx !== -1 && (isHashComment || isSql || commentIdx === 0 || line[commentIdx - 1] !== ':')
      ? commentIdx
      : -1;

  const codePart = validCommentIdx >= 0 ? line.slice(0, validCommentIdx) : line;
  const commentPart = validCommentIdx >= 0 ? line.slice(validCommentIdx) : '';

  const tokens: React.ReactNode[] = [];
  const regex = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = regex.exec(codePart)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(codePart.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      tokens.push(
        <span key={`${lineKey}-s-${idx++}`} className="text-[#0f766e] dark:text-[#5eead4]">
          {tok}
        </span>
      );
    } else if (/^\d/.test(tok)) {
      tokens.push(
        <span key={`${lineKey}-n-${idx++}`} className="text-[#b45309] dark:text-[#fbbf24]">
          {tok}
        </span>
      );
    } else if (CODE_KEYWORDS.has(tok) || CODE_KEYWORDS.has(tok.toLowerCase())) {
      tokens.push(
        <span key={`${lineKey}-k-${idx++}`} className="font-semibold text-[var(--e3)]">
          {tok}
        </span>
      );
    } else {
      tokens.push(tok);
    }
    lastIndex = match.index + tok.length;
  }

  if (lastIndex < codePart.length) {
    tokens.push(codePart.slice(lastIndex));
  }
  if (commentPart) {
    tokens.push(
      <span key={`${lineKey}-cm`} className="italic text-[var(--mute)]">
        {commentPart}
      </span>
    );
  }
  return tokens;
}

function sanitizeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('/')) return null;
  try {
    const parsed = new URL(trimmed, 'https://example.invalid');
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  let escaped = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableSeparator(line: string): Array<'left' | 'center' | 'right'> | null {
  if (!line.includes('|')) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: Array<'left' | 'center' | 'right'> = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) aligns.push('center');
    else if (cell.endsWith(':')) aligns.push('right');
    else aligns.push('left');
  }
  return aligns;
}

function parseBlocks(markdown: string): Block[] {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})\s*([A-Za-z0-9_+#.\-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const markerLen = fenceMatch[1].length;
      const lang = fenceMatch[2] || 'text';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const closeTrim = lines[i].trim();
        if (
          closeTrim.length >= markerLen &&
          new RegExp(`^\\${marker}{${markerLen},}\\s*$`).test(closeTrim)
        ) {
          i += 1;
          break;
        }
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    if (trimmed === '$$') {
      const mathLines: string[] = [];
      i += 1;
      while (i < lines.length && lines[i].trim() !== '$$') {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'math', latex: mathLines.join('\n') });
      continue;
    }
    if (trimmed.startsWith('$$') && trimmed.endsWith('$$') && trimmed.length > 4) {
      blocks.push({ type: 'math', latex: trimmed.slice(2, -2).trim() });
      i += 1;
      continue;
    }

    if (/^(\*\s*\*\s*\*|-{3,}|_{3,})\s*$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        text: headingMatch[2].trim(),
      });
      i += 1;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length) {
      const aligns = parseTableSeparator(lines[i + 1]);
      if (aligns) {
        const headers = splitTableRow(line);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        blocks.push({ type: 'table', headers, aligns, rows });
        continue;
      }
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    const ulMatch = /^[-*+]\s+(.*)$/.exec(trimmed);
    const olMatch = /^\d+\.\s+(.*)$/.exec(trimmed);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const items: string[] = [];
      const itemRegex = ordered ? /^\d+\.\s+(.*)$/ : /^[-*+]\s+(.*)$/;
      while (i < lines.length) {
        const lTrim = lines[i].trim();
        const m = itemRegex.exec(lTrim);
        if (m) {
          items.push(m[1]);
          i += 1;
        } else if (
          lTrim &&
          !/^#{1,6}\s+/.test(lTrim) &&
          !/^(`{3,}|~{3,})/.test(lTrim) &&
          items.length > 0 &&
          /^\s{2,}/.test(lines[i])
        ) {
          items[items.length - 1] += ` ${lTrim}`;
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrim = next.trim();
      if (!nextTrim) break;
      if (
        /^(`{3,}|~{3,})/.test(nextTrim) ||
        nextTrim.startsWith('$$') ||
        /^#{1,6}\s+/.test(nextTrim) ||
        nextTrim.startsWith('>') ||
        /^[-*+]\s+/.test(nextTrim) ||
        /^\d+\.\s+/.test(nextTrim) ||
        /^(\*\s*\*\s*\*|-{3,}|_{3,})\s*$/.test(nextTrim)
      ) {
        break;
      }
      if (nextTrim.includes('|') && i + 1 < lines.length && parseTableSeparator(lines[i + 1])) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let remaining = text;
  let idx = 0;

  while (remaining.length > 0) {
    const codeMatch = /^`([^`\n]+)`/.exec(remaining);
    if (codeMatch) {
      nodes.push(
        <code
          key={`${keyPrefix}-c-${idx++}`}
          className="rounded-md bg-[color-mix(in_srgb,var(--line)_55%,var(--bg))] px-1.5 py-0.5 font-mono text-[0.86em] text-[var(--ink)]"
        >
          {codeMatch[1]}
        </code>
      );
      remaining = remaining.slice(codeMatch[0].length);
      continue;
    }

    if (remaining.startsWith('$') && !remaining.startsWith('$$')) {
      const end = remaining.indexOf('$', 1);
      if (end > 1) {
        const candidate = remaining.slice(1, end);
        const fullMatch = remaining.slice(0, end + 1);
        if (!candidate.includes('\n') && !isLikelyCurrency(fullMatch) && !/^\s|\s$/.test(candidate)) {
          const html = renderKatexToHtml(candidate, false);
          nodes.push(
            <span
              key={`${keyPrefix}-m-${idx++}`}
              className="inline-block align-middle"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
          remaining = remaining.slice(end + 1);
          continue;
        }
      }
    }

    const linkMatch = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(remaining);
    if (linkMatch) {
      const safeUrl = sanitizeHref(linkMatch[2]);
      if (safeUrl) {
        nodes.push(
          <a
            key={`${keyPrefix}-a-${idx++}`}
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-[var(--e3)] underline decoration-[var(--e3)] decoration-1 underline-offset-2 hover:opacity-80"
          >
            {renderInline(linkMatch[1], `${keyPrefix}-al-${idx}`)}
          </a>
        );
      } else {
        nodes.push(<span key={`${keyPrefix}-at-${idx++}`}>{linkMatch[1]}</span>);
      }
      remaining = remaining.slice(linkMatch[0].length);
      continue;
    }

    const boldMatch = /^(\*\*|__)(.+?)\1/.exec(remaining);
    if (boldMatch) {
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold text-[var(--ink)]">
          {renderInline(boldMatch[2], `${keyPrefix}-bi-${idx}`)}
        </strong>
      );
      remaining = remaining.slice(boldMatch[0].length);
      continue;
    }

    const strikeMatch = /^~~(.+?)~~/.exec(remaining);
    if (strikeMatch) {
      nodes.push(
        <del key={`${keyPrefix}-s-${idx++}`} className="opacity-75">
          {renderInline(strikeMatch[1], `${keyPrefix}-si-${idx}`)}
        </del>
      );
      remaining = remaining.slice(strikeMatch[0].length);
      continue;
    }

    const italicMatch = /^(\*|_)(?!\s)([^*\n]+?)(?<!\s)\1/.exec(remaining);
    if (italicMatch) {
      nodes.push(
        <em key={`${keyPrefix}-i-${idx++}`} className="italic">
          {renderInline(italicMatch[2], `${keyPrefix}-ii-${idx}`)}
        </em>
      );
      remaining = remaining.slice(italicMatch[0].length);
      continue;
    }

    if (remaining.startsWith('\n')) {
      nodes.push(<br key={`${keyPrefix}-br-${idx++}`} />);
      remaining = remaining.slice(1);
      continue;
    }

    const nextToken = remaining.search(/[`$[*_~\n]/);
    if (nextToken === -1) {
      nodes.push(remaining);
      break;
    }
    if (nextToken === 0) {
      nodes.push(remaining[0]);
      remaining = remaining.slice(1);
    } else {
      nodes.push(remaining.slice(0, nextToken));
      remaining = remaining.slice(nextToken);
    }
  }

  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const lines = useMemo(() => code.split('\n'), [code]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      globalThis.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--line)] bg-[color-mix(in_srgb,var(--bg)_78%,var(--card))]">
      <div className="flex items-center justify-between border-b border-[color-mix(in_srgb,var(--line)_75%,transparent)] px-3 py-1.5 text-[11px] font-medium text-[var(--mute)]">
        <span className="font-mono uppercase tracking-wider">{lang || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--mute)] transition-colors hover:bg-[color-mix(in_srgb,var(--line)_45%,transparent)] hover:text-[var(--ink)]"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[var(--ok)]" aria-hidden="true" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 text-[13px] leading-[1.6] text-[var(--ink)]">
        <code className="font-mono">
          {lines.map((line, i) => (
            <React.Fragment key={i}>
              {highlightCodeLine(line, lang, `ln-${i}`)}
              {i < lines.length - 1 ? '\n' : null}
            </React.Fragment>
          ))}
        </code>
      </pre>
    </div>
  );
}

export function AssistantMarkdown({ content }: AssistantMarkdownProps) {
  const blocks = useMemo(() => parseBlocks(content), [content]);

  return (
    <div className="space-y-2.5 text-[14.5px] leading-[1.68] text-[var(--ink)] break-words">
      {blocks.map((block, i) => {
        const key = `blk-${i}`;
        if (block.type === 'code') {
          return <CodeBlock key={key} lang={block.lang} code={block.code} />;
        }
        if (block.type === 'math') {
          return (
            <div
              key={key}
              className="my-3 overflow-x-auto rounded-xl border border-[color-mix(in_srgb,var(--line)_75%,transparent)] bg-[var(--bg)] px-4 py-3 text-center"
              dangerouslySetInnerHTML={{ __html: renderKatexToHtml(block.latex, true) }}
            />
          );
        }
        if (block.type === 'hr') {
          return <hr key={key} className="my-3 border-[var(--line)]" />;
        }
        if (block.type === 'heading') {
          const sizeClass =
            block.level === 1
              ? 'text-xl font-bold mt-4'
              : block.level === 2
                ? 'text-lg font-bold mt-3.5'
                : block.level === 3
                  ? 'text-[15.5px] font-semibold mt-3'
                  : 'text-[14.5px] font-semibold mt-2.5';
          const HeadingTag = (`h${block.level}` as unknown) as React.ElementType;
          return (
            <HeadingTag key={key} className={`${sizeClass} tracking-tight text-[var(--ink)]`}>
              {renderInline(block.text, key)}
            </HeadingTag>
          );
        }
        if (block.type === 'blockquote') {
          return (
            <blockquote
              key={key}
              className="my-2 border-l-2 border-[var(--e3)] pl-3.5 italic text-[var(--mute)]"
            >
              {block.lines.map((line, li) => (
                <p key={`${key}-q-${li}`}>{renderInline(line, `${key}-q-${li}`)}</p>
              ))}
            </blockquote>
          );
        }
        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag
              key={key}
              className={`my-2 space-y-1 pl-5 ${block.ordered ? 'list-decimal' : 'list-disc'}`}
            >
              {block.items.map((item, li) => (
                <li key={`${key}-li-${li}`} className="pl-0.5">
                  {renderInline(item, `${key}-li-${li}`)}
                </li>
              ))}
            </ListTag>
          );
        }
        if (block.type === 'table') {
          return (
            <div key={key} className="my-3 overflow-x-auto rounded-xl border border-[var(--line)]">
              <table className="w-full border-collapse text-left text-[13.5px]">
                <thead className="bg-[color-mix(in_srgb,var(--line)_35%,var(--bg))]">
                  <tr>
                    {block.headers.map((head, hi) => (
                      <th
                        key={`${key}-th-${hi}`}
                        className="border-b border-[var(--line)] px-3 py-2 font-semibold text-[var(--ink)]"
                        style={{ textAlign: block.aligns[hi] || 'left' }}
                      >
                        {renderInline(head, `${key}-th-${hi}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr
                      key={`${key}-tr-${ri}`}
                      className="border-b border-[color-mix(in_srgb,var(--line)_60%,transparent)] last:border-b-0"
                    >
                      {block.headers.map((_, ci) => (
                        <td
                          key={`${key}-td-${ri}-${ci}`}
                          className="px-3 py-2 align-top text-[var(--ink)]"
                          style={{ textAlign: block.aligns[ci] || 'left' }}
                        >
                          {renderInline(row[ci] ?? '', `${key}-td-${ri}-${ci}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return <p key={key}>{renderInline(block.text, key)}</p>;
      })}
    </div>
  );
}
