import { StudyTopic } from '../types';

export interface ParsedSpecLine {
  name: string;
  specCode?: string;
  summary: string;
  parentIndex: number | null;
  depth: number;
}

export interface TopicRollupStats {
  leafTotal: number;
  done: number;
  ok: number;
  weak: number;
  unstarted: number;
  pct: number;
}

export function getTopicConfidenceLevel(t: StudyTopic): 0 | 1 | 2 | 3 {
  if (t.confidence === 0 || t.confidence === 1 || t.confidence === 2 || t.confidence === 3) {
    return t.confidence;
  }
  return t.completed ? 3 : 0;
}

/**
 * Returns the parent code of a hierarchical spec code if one exists.
 * Examples:
 * - "4.2.1" -> "4.2"
 * - "4.2"   -> "4"
 * - "4.2a"  -> "4.2"
 * - "4.2.a" -> "4.2"
 * - "4"     -> null
 */
function getParentSpecCode(code: string): string | null {
  const trimmed = code.trim();
  if (!trimmed) return null;
  // Trailing letter after dot like "4.2.a"
  const dotLetter = trimmed.match(/^(.+\d)\.[a-z]$/i);
  if (dotLetter) return dotLetter[1];
  // Trailing letter attached like "4.2a" or "1a"
  const letterMatch = trimmed.match(/^(.+\d)[a-z]$/i);
  if (letterMatch) return letterMatch[1];
  // Dot-separated segments like "4.2.1"
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot > 0) return trimmed.slice(0, lastDot);
  return null;
}

interface SplitCodeResult {
  specCode?: string;
  name: string;
  /** Semantic outline tier used when two lines share identical indentation. Lower = higher in hierarchy. */
  tier: number;
  /** Whether the code is a dot-numbered/hierarchical code eligible for code-prefix parent lookup. */
  isDotCode: boolean;
  /** Lowercase single letter when this line is a lettered list item like "a)" (helps disambiguate "i)"). */
  letterCode?: string;
}

const KEYWORD_TIER_0 = /^(paper|component|module|part)\s+([A-Z0-9]+(?:\.\d+)*)(?:\s*[:\-–—.]\s*|\s+|$)(.*)$/i;
const KEYWORD_TIER_1 = /^(section|unit|theme|chapter|option|block)\s+([A-Z0-9]+(?:\.\d+)*)(?:\s*[:\-–—.]\s*|\s+|$)(.*)$/i;
const KEYWORD_TIER_2 = /^(topic|area|strand|sub-?topic)\s+([A-Z0-9]+(?:\.\d+)*)(?:\s*[:\-–—.]\s*|\s+|$)(.*)$/i;

const ROMAN_LOWER_RE = /^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii)$/i;

/**
 * Splits a single line (already stripped of leading whitespace & bullets) into optional specCode,
 * clean name, and semantic outline tier.
 * Avoids misclassifying 4-digit years (e.g. "1918 Armistice") as spec codes.
 */
function splitSpecCodeAndName(
  text: string,
  prevLetterCode: string | null,
  wasBullet: boolean
): SplitCodeResult {
  const clean = text.replace(/\t+/g, ' ').replace(/\s{2,}/g, ' ').trim();

  // Keyword headers (Paper 1, Unit 2, Section A, Topic 3, etc.)
  const kwGroups: Array<[RegExp, number]> = [
    [KEYWORD_TIER_0, 1],
    [KEYWORD_TIER_1, 2],
    [KEYWORD_TIER_2, 3],
  ];
  for (const [re, tier] of kwGroups) {
    const m = clean.match(re);
    if (m) {
      const label = `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2].toUpperCase()}`;
      const rest = (m[3] || '').trim();
      if (rest) {
        return { specCode: label, name: rest, tier, isDotCode: false };
      }
      return { name: label, tier, isDotCode: false };
    }
  }

  // Multi-part dot codes (1.1, 4.2.1.3, 4.2a, 4.2.a, B1.2)
  const dotted = clean.match(/^([A-Z]{0,3}\d+(?:\.\d+)+(?:\.?[a-z])?)[.):\-–—]?\s+(.+)$/i);
  if (dotted && dotted[2].trim()) {
    const code = dotted[1].trim();
    const segments = code.split('.').length + (/\d[a-z]$/i.test(code) ? 1 : 0);
    return {
      specCode: code,
      name: dotted[2].trim(),
      tier: 9 + Math.min(segments, 8),
      isDotCode: true,
    };
  }

  // Parenthesised or trailing-punctuation roman numerals: (i), (ii), (iv), i), ii)
  const romanMatch = clean.match(/^\(?([ivx]{1,4})[.)]\s+(.+)$/i);
  if (romanMatch && ROMAN_LOWER_RE.test(romanMatch[1]) && romanMatch[2].trim()) {
    const token = romanMatch[1].toLowerCase();
    // If previous letter item was "h" and token is "i" (or "u" -> "v", "w" -> "x"), treat as letter not roman
    const continuesLetter =
      (token === 'i' && prevLetterCode === 'h') ||
      (token === 'v' && prevLetterCode === 'u') ||
      (token === 'x' && prevLetterCode === 'w');
    const isSingleAmbiguous =
      token.length === 1 &&
      (token === 'v' || token === 'x' || (token === 'i' && continuesLetter));
    if (!isSingleAmbiguous) {
      return {
        specCode: token,
        name: romanMatch[2].trim(),
        tier: 21,
        isDotCode: false,
      };
    }
  }

  // Single-letter sub-points: a), (a), a., A), (A)
  const letterMatch = clean.match(/^\(?([a-z])[.)]\s+(.+)$/i);
  if (letterMatch && letterMatch[2].trim()) {
    const ch = letterMatch[1];
    return {
      specCode: ch,
      name: letterMatch[2].trim(),
      tier: ch === ch.toUpperCase() && !clean.startsWith('(') ? 19 : 20,
      isDotCode: false,
      letterCode: ch.toLowerCase(),
    };
  }

  // Single short numeric code with explicit separator or 1-2 digits (1. Topic, 2) Topic, 1a Topic, B1: Topic, 1 Topic)
  const single = clean.match(/^([A-Z]{0,3}\d{1,2}[a-z]?)(?:[.):\-–—]\s+|\s+)(.+)$/i);
  if (single) {
    const code = single[1].trim();
    const rest = single[2].trim();
    const hasPunct = /^[A-Z]{0,3}\d{1,2}[a-z]?[.):\-–—]\s+/i.test(clean);
    const hasAlphaPrefix = /^[A-Z]/i.test(code);
    const hasAlphaSuffix = /\d[a-z]$/i.test(code);
    if (rest && (hasPunct || hasAlphaPrefix || hasAlphaSuffix || /^\d{1,2}$/.test(code))) {
      return {
        specCode: code,
        name: rest,
        tier: hasAlphaSuffix ? 11 : 10,
        isDotCode: true,
      };
    }
  }

  return {
    name: clean,
    tier: wasBullet ? 30 : 5,
    isDotCode: false,
  };
}

/**
 * Extracts indented plain text from clipboard HTML (Google Docs, Microsoft Word, Notion, webpages)
 * when the HTML actually contains nested lists, aria-level/mso-list levels, headings, or indented paragraphs.
 * Returns null if the HTML is flat/unstructured so the caller falls back to plain-text paste.
 */
export function extractIndentedTextFromHtml(html: string): string | null {
  if (!html || typeof DOMParser === 'undefined') return null;
  if (!/<(ul|ol|li|h[1-6]|p|div|tr)\b/i.test(html)) return null;

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(html, 'text/html');
  } catch {
    return null;
  }

  const lines: Array<{ level: number; text: string }> = [];
  let sawHierarchy = false;

  // Find minimum heading level present so relative heading nesting starts at 0
  const headings = Array.from(doc.body.querySelectorAll('h1,h2,h3,h4,h5,h6'));
  let minHeading = 7;
  for (const h of headings) {
    const n = Number(h.tagName.slice(1));
    if (n < minHeading) minHeading = n;
  }
  const hasHeadings = minHeading <= 6;
  let activeHeadingOffset = -1;

  const cleanText = (raw: string) =>
    raw
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const extractOwnTextWithoutNestedLists = (el: Element): string => {
    let out = '';
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        out += child.textContent || '';
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const ce = child as Element;
        const tag = ce.tagName.toLowerCase();
        if (tag === 'ul' || tag === 'ol' || tag === 'script' || tag === 'style') continue;
        // Skip Word's decorative auto-bullet spans
        const styleAttr = (ce.getAttribute('style') || '').toLowerCase();
        if (styleAttr.includes('mso-list:ignore') || styleAttr.includes('mso-list: ignore')) continue;
        if (tag === 'br') {
          out += ' ';
          continue;
        }
        out += extractOwnTextWithoutNestedLists(ce);
      }
    }
    return cleanText(out);
  };

  const getMsoListLevel = (el: Element): number | null => {
    const style = el.getAttribute('style') || '';
    const m = style.match(/mso-list\s*:[^;]*\blevel(\d+)/i);
    if (m) return Math.max(0, Number(m[1]) - 1);
    return null;
  };

  const getMarginIndentLevel = (el: Element): number => {
    const style = el.getAttribute('style') || '';
    const m = style.match(/(?:margin|padding)-left\s*:\s*([\d.]+)\s*(pt|px|em|rem)/i);
    if (!m) return 0;
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    const px = unit === 'pt' ? val * 1.333 : unit === 'em' || unit === 'rem' ? val * 16 : val;
    if (px < 16) return 0;
    return Math.min(8, Math.floor(px / 24));
  };

  const walk = (node: Element, listDepth: number) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'meta' || tag === 'link') continue;

      if (/^h[1-6]$/.test(tag)) {
        const text = cleanText(child.textContent || '');
        if (text) {
          const hLevel = Number(tag.slice(1)) - minHeading;
          lines.push({ level: hLevel, text });
          activeHeadingOffset = hLevel;
          if (hLevel > 0 || hasHeadings) sawHierarchy = true;
        }
        continue;
      }

      if (tag === 'ul' || tag === 'ol') {
        const nextDepth = listDepth + 1;
        if (nextDepth > 0) sawHierarchy = true;
        walk(child, nextDepth);
        continue;
      }

      if (tag === 'li') {
        const ariaLevelAttr = child.getAttribute('aria-level');
        const ariaLevel = ariaLevelAttr ? Math.max(0, Number(ariaLevelAttr) - 1) : null;
        const baseListLevel = ariaLevel !== null && !Number.isNaN(ariaLevel) ? ariaLevel : Math.max(0, listDepth);
        if (baseListLevel > 0) sawHierarchy = true;
        const text = extractOwnTextWithoutNestedLists(child);
        const totalLevel = (activeHeadingOffset >= 0 ? activeHeadingOffset + 1 : 0) + baseListLevel;
        if (totalLevel > 0) sawHierarchy = true;
        if (text) {
          lines.push({ level: totalLevel, text });
        }
        for (const sub of Array.from(child.children)) {
          const subTag = sub.tagName.toLowerCase();
          if (subTag === 'ul' || subTag === 'ol') {
            sawHierarchy = true;
            walk(sub, baseListLevel + 1);
          }
        }
        continue;
      }

      if (tag === 'p') {
        const text = extractOwnTextWithoutNestedLists(child);
        if (text) {
          const msoLvl = getMsoListLevel(child);
          const marginLvl = getMarginIndentLevel(child);
          const rawLvl = msoLvl !== null ? msoLvl : marginLvl;
          if (rawLvl > 0) sawHierarchy = true;
          const totalLevel = (activeHeadingOffset >= 0 ? activeHeadingOffset + 1 : 0) + rawLvl;
          lines.push({ level: totalLevel, text });
        }
        continue;
      }

      if (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'blockquote') {
        const hasBlockChild = Array.from(child.children).some((c) =>
          /^(div|p|ul|ol|li|h[1-6]|section|article|table|blockquote)$/i.test(c.tagName)
        );
        if (hasBlockChild) {
          walk(child, listDepth);
        } else {
          const text = cleanText(child.textContent || '');
          if (text) {
            const marginLvl = getMarginIndentLevel(child);
            if (marginLvl > 0) sawHierarchy = true;
            lines.push({
              level: (activeHeadingOffset >= 0 ? activeHeadingOffset + 1 : 0) + marginLvl,
              text,
            });
          }
        }
        continue;
      }

      walk(child, listDepth);
    }
  };

  walk(doc.body, -1);

  if (lines.length === 0 || !sawHierarchy) return null;
  const maxLevel = lines.reduce((m, l) => Math.max(m, l.level), 0);
  if (maxLevel === 0) return null;

  return lines.map((l) => `${'  '.repeat(l.level)}${l.text}`).join('\n');
}

/**
 * Parses bulk-pasted specification lines into a flat list with parentIndex and depth.
 * Supports:
 * - Indentation (spaces, tabs, NBSP, em/en spaces) and `>` prefixes
 * - Markdown headings (`#`, `##`, `###`, ...)
 * - Automatic nesting of flat dot-numbered spec codes (e.g. 1 -> 1.1 -> 1.1.1 -> 1.1.1a)
 * - Exam-board outline tiers when unindented (Paper/Unit/Topic -> 1. -> 1.1 -> a) -> i) -> bullet)
 * - Optional leading bullets (-, *, •, –, —, ◦, ▪)
 * - Optional summary after `|`
 */
export function parseBulkSpecLines(
  rawText: string,
  options?: { splitSingleLineCommas?: boolean }
): ParsedSpecLine[] {
  const normalized = rawText.replace(/\r\n?/g, '\n');

  if (
    options?.splitSingleLineCommas &&
    !normalized.includes('\n') &&
    !/^\s*(#{1,6}\s|>+|[-*•◦▪–—]\s)/.test(normalized)
  ) {
    const parts = normalized
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 1) {
      return parts.map((p) => {
        const { specCode, name } = splitSpecCodeAndName(p, null, false);
        return {
          name,
          ...(specCode ? { specCode } : {}),
          summary: '',
          parentIndex: null,
          depth: 0,
        };
      });
    }
  }

  const rawLines = normalized.split('\n');

  // Detect minimum markdown heading level if markdown headings are used
  let minHashLevel = 7;
  for (const raw of rawLines) {
    const hm = raw.trimStart().match(/^(#{1,6})\s+/);
    if (hm && hm[1].length < minHashLevel) {
      minHashLevel = hm[1].length;
    }
  }

  const results: ParsedSpecLine[] = [];
  const stack: Array<{ indent: number; tier: number; index: number }> = [];
  // Map of `${scopeKey}::${codeLower}` -> index, so "1.1" under Chemistry never attaches to Biology's "1"
  const codeToIndexByScope = new Map<string, number>();
  let prevLetterCode: string | null = null;

  for (const raw of rawLines) {
    if (!raw.replace(/[\s\u00A0\u2002\u2003\u2009]/g, '')) continue;

    // Measure leading whitespace
    let indent = 0;
    let pos = 0;
    while (pos < raw.length) {
      const ch = raw[pos];
      if (ch === ' ' || ch === '\u00A0' || ch === '\u2002' || ch === '\u2009') indent += 1;
      else if (ch === '\t' || ch === '\u2003') indent += 2;
      else break;
      pos += 1;
    }

    let body = raw.slice(pos).trim();

    // Handle leading ">" / ">>" hierarchy markers
    const arrowMatch = body.match(/^(>+)\s*(.+)$/);
    if (arrowMatch && indent === 0) {
      indent = arrowMatch[1].length * 2;
      body = arrowMatch[2].trim();
    }

    // Handle markdown headings (#, ##, ###)
    let forcedHeadingTier: number | null = null;
    const hashMatch = body.match(/^(#{1,6})\s+(.+)$/);
    if (hashMatch) {
      forcedHeadingTier = -10 + (hashMatch[1].length - minHashLevel);
      body = hashMatch[2].trim();
    }

    // Strip optional bullet marker
    let wasBullet = false;
    const bulletMatch = body.match(/^[-*•◦▪▫▸►–—·●○■□]\s+(.+)$/);
    if (bulletMatch) {
      wasBullet = true;
      body = bulletMatch[1].trim();
    }

    const [rawNamePart, ...rest] = body.split('|');
    const summary = rest.join('|').trim();
    const split = splitSpecCodeAndName(rawNamePart || '', prevLetterCode, wasBullet);
    if (!split.name) continue;

    if (split.letterCode) {
      prevLetterCode = split.letterCode;
    } else if (split.tier < 20) {
      prevLetterCode = null;
    }

    const effectiveTier = forcedHeadingTier !== null ? forcedHeadingTier : split.tier;

    // Pop any stack entries that are strictly more indented than this line
    while (stack.length > 0 && stack[stack.length - 1].indent > indent) {
      stack.pop();
    }

    // Determine the enclosing indent scope (nearest ancestor with indent < current indent)
    let enclosingIndex: number | null = null;
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i].indent < indent) {
        enclosingIndex = stack[i].index;
        break;
      }
    }
    const scopeKey = enclosingIndex === null ? 'root' : String(enclosingIndex);

    // At the same indentation level, first try matching an exact parent spec code (e.g. 1.1.1 -> 1.1)
    let parentIndex: number | null = null;
    let matchedByCode = false;
    if (split.isDotCode && split.specCode) {
      let candidate = getParentSpecCode(split.specCode);
      while (candidate) {
        const hit = codeToIndexByScope.get(`${scopeKey}::${candidate.toLowerCase()}`);
        if (hit !== undefined) {
          parentIndex = hit;
          matchedByCode = true;
          // Trim stack back to the matched parent so subsequent lines nest cleanly under it
          while (stack.length > 0 && stack[stack.length - 1].index !== hit) {
            stack.pop();
          }
          break;
        }
        candidate = getParentSpecCode(candidate);
      }
    }

    if (!matchedByCode) {
      // Pop same-indent items that have equal or deeper semantic tier
      while (
        stack.length > 0 &&
        stack[stack.length - 1].indent === indent &&
        stack[stack.length - 1].tier >= effectiveTier
      ) {
        stack.pop();
      }
      parentIndex = stack.length > 0 ? stack[stack.length - 1].index : null;
    }

    const idx = results.length;
    const depth = parentIndex === null ? 0 : results[parentIndex].depth + 1;
    results.push({
      name: split.name,
      ...(split.specCode ? { specCode: split.specCode } : {}),
      summary,
      parentIndex,
      depth,
    });

    if (split.isDotCode && split.specCode) {
      codeToIndexByScope.set(`${scopeKey}::${split.specCode.toLowerCase()}`, idx);
    }
    stack.push({ indent, tier: effectiveTier, index: idx });
  }

  return results;
}

/**
 * Returns a Set of topic IDs that have at least one valid child inside `subjectTopics`.
 */
export function getParentTopicIdSet(subjectTopics: StudyTopic[]): Set<string> {
  const validIds = new Set(subjectTopics.map((t) => t.id));
  const parents = new Set<string>();
  for (const t of subjectTopics) {
    if (t.parentTopicId && t.parentTopicId !== t.id && validIds.has(t.parentTopicId)) {
      parents.add(t.parentTopicId);
    }
  }
  return parents;
}

/**
 * Computes rolled-up leaf descendant progress for every topic in a subject.
 * Parent nodes aggregate their leaf descendants; leaf nodes return their own 1-item stats.
 */
export function computeTopicRollups(subjectTopics: StudyTopic[]): Map<string, TopicRollupStats> {
  const byId = new Map(subjectTopics.map((t) => [t.id, t]));
  const childrenMap = new Map<string, string[]>();
  for (const t of subjectTopics) {
    if (t.parentTopicId && t.parentTopicId !== t.id && byId.has(t.parentTopicId)) {
      const list = childrenMap.get(t.parentTopicId) || [];
      list.push(t.id);
      childrenMap.set(t.parentTopicId, list);
    }
  }

  const cache = new Map<string, TopicRollupStats>();
  const visiting = new Set<string>();

  const compute = (id: string): TopicRollupStats => {
    const cached = cache.get(id);
    if (cached) return cached;
    if (visiting.has(id)) {
      return { leafTotal: 0, done: 0, ok: 0, weak: 0, unstarted: 0, pct: 0 };
    }
    visiting.add(id);

    const children = childrenMap.get(id) || [];
    let res: TopicRollupStats;

    if (children.length === 0) {
      const topic = byId.get(id);
      const c = topic ? getTopicConfidenceLevel(topic) : 0;
      res = {
        leafTotal: 1,
        done: c === 3 ? 1 : 0,
        ok: c === 2 ? 1 : 0,
        weak: c === 1 ? 1 : 0,
        unstarted: c === 0 ? 1 : 0,
        pct: Math.round((c / 3) * 100),
      };
    } else {
      let leafTotal = 0;
      let done = 0;
      let ok = 0;
      let weak = 0;
      let unstarted = 0;
      for (const childId of children) {
        const sub = compute(childId);
        leafTotal += sub.leafTotal;
        done += sub.done;
        ok += sub.ok;
        weak += sub.weak;
        unstarted += sub.unstarted;
      }
      const weighted = done * 3 + ok * 2 + weak * 1;
      res = {
        leafTotal,
        done,
        ok,
        weak,
        unstarted,
        pct: leafTotal > 0 ? Math.round((weighted / (leafTotal * 3)) * 100) : 0,
      };
    }

    visiting.delete(id);
    cache.set(id, res);
    return res;
  };

  for (const t of subjectTopics) {
    compute(t.id);
  }
  return cache;
}

/**
 * Recomputes confidence & completed on all ancestor topics of `changedTopicId`
 * within a single subject so parent nodes accurately reflect their leaf descendants.
 */
export function recomputeAncestorConfidence(
  allTopics: StudyTopic[],
  subjectId: string,
  changedTopicId: string
): StudyTopic[] {
  const subjTopics = allTopics.filter((t) => t.subjectId === subjectId && !t.noteOnly);
  const byId = new Map(subjTopics.map((t) => [t.id, t]));
  const ancestorIds = new Set<string>();
  let cur = byId.get(changedTopicId)?.parentTopicId;
  while (cur && byId.has(cur) && !ancestorIds.has(cur)) {
    ancestorIds.add(cur);
    cur = byId.get(cur)?.parentTopicId;
  }
  if (ancestorIds.size === 0) return allTopics;

  const rollups = computeTopicRollups(subjTopics);
  return allTopics.map((t) => {
    if (!ancestorIds.has(t.id)) return t;
    const r = rollups.get(t.id);
    if (!r || r.leafTotal === 0) return t;
    let nextConf: 0 | 1 | 2 | 3;
    if (r.unstarted === r.leafTotal) nextConf = 0;
    else if (r.done === r.leafTotal) nextConf = 3;
    else {
      const avg = (r.done * 3 + r.ok * 2 + r.weak * 1) / r.leafTotal;
      nextConf = avg >= 1.75 ? 2 : 1;
    }
    if (t.confidence === nextConf && t.completed === (nextConf === 3)) return t;
    return {
      ...t,
      confidence: nextConf,
      completed: nextConf === 3,
    };
  });
}
