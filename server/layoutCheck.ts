import { isApproved, siteOf } from './references';
import { voiceFromOutline, voiceIssue, youSectionIssue, type Voice } from './voice';
import { qualityIssues } from './quality';
import { coverageIssue } from './coverage';
import { evidenceFromOutline, evidenceIssues, type Evidence } from './evidence';
import { describeBlocks, patternsFromOutline, patternsText, specialsOf, type PatternBlock, type SamplePatterns, type SectionPattern } from './samplePatterns';
// Checks a finished article against the client's sample template and word range, and builds the
// instructions for a correction pass. The checks are deterministic so the model can't "agree"
// that it followed the format when it didn't. Body sections are compared with the sample's exact
// section patterns, so a layout the sample never uses is caught even if no rule names it.

export type BlockKind = 'para' | 'table' | 'bullets' | 'numbered' | 'faq' | 'callout';

export interface Section {
  heading: string;
  blocks: { kind: BlockKind; label?: string; leadIn?: boolean; cols?: number; rows?: number; items?: number }[];
}

export interface LayoutSpec {
  minWords: number;
  maxWords: number;
  callouts: string[];
  /** Closing sections in order, with the only block kinds each may contain. */
  closing: { heading: string; kinds: BlockKind[]; /** Table rows or list items in the sample. */ count?: number }[];
  faqCount: number;
  /** Paragraphs that follow each callout label in the sample. */
  calloutParas: number;
  /** Typical words per body paragraph in the sample (median); 0 when unknown. */
  typicalParaWords?: number;
  /** How much the sample speaks to the reader as "you". */
  voice?: Voice | null;
  /** The sample's use of figures and named guidance; the live final check falls back to a default bar. */
  evidence?: Evidence | null;
  /** Check repetition, generic deferrals and caveats, and sentence length (live articles only). */
  quality?: boolean;
  /** Minimum "you/your" uses in every section (live articles only). */
  youPerSection?: number;
  /** Focus keyword that must appear in the second paragraph of Final Thoughts. */
  focusKeyword?: string;
  /** Approved sites that have checked references available; the references must include one from each. */
  referenceSites?: string[];
  /** Questions the research says the article must answer, and the topic (to ignore its own words). */
  mustCover?: string[];
  topic?: string;
  /** The sample's exact intro and body section patterns. */
  patterns: SamplePatterns;
  /** Exact References heading text used by the sample, e.g. "References:". */
  referencesHeading: string;
  minReferences: number;
  noDoiLinks: boolean;
  internalLinkUrls: string[];
  /** Client-approved sites or pages; when set, every reference must come from them. */
  approvedSources?: string[];
}

type SpecBase = Omit<
  LayoutSpec,
  'callouts' | 'closing' | 'faqCount' | 'calloutParas' | 'patterns' | 'referencesHeading'
>;

export interface LayoutReport {
  wordCount: number;
  issues: string[];
}

const KIND_NAMES: Record<BlockKind, string> = {
  para: 'paragraph',
  table: 'table',
  bullets: 'bulleted list',
  numbered: 'numbered list',
  faq: 'FAQ item',
  callout: 'callout label',
};

const isReferencesHeading = (h: string) => /^references:?$/i.test(h.trim());
const CLOSING_ORDER = ['Myth vs Fact', 'Key Takeaways', 'Frequently Asked Questions', 'Final Thoughts', 'References'];

/** Words in the article, excluding the References section (the range the client defines). */
export function countWords(markdown: string): number {
  const body = markdown.split(/\n(?=#{1,3}\s+References:?\s*$)/im)[0];
  const plain = body
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*\|?\s*:?-{3,}.*$/gm, ' ')
    .replace(/[#*_>|`]/g, ' ');
  return (plain.match(/[\p{L}\p{N}][\p{L}\p{N}’'.,%–-]*/gu) || []).length;
}

const BOLD_ONLY = /^\*\*([^*]+?)\*\*:?$/;
const isQuestion = (t: string) => /^\d+[.)]\s/.test(t) || /\?$/.test(t);

/** Splits Markdown into "## " sections and classifies their blocks. */
export function parseSections(markdown: string): Section[] {
  const sections: Section[] = [{ heading: '', blocks: [] }];
  const groups: string[][] = [];
  let current: string[] = [];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');

  const pushGroup = () => {
    if (current.length) groups.push(current);
    current = [];
  };
  const classify = (group: string[]) => {
    const sec = sections[sections.length - 1];
    const first = group[0].trim();
    if (first.startsWith('|')) {
      const rows = group.filter((l) => l.trim().startsWith('|') && !/^\s*\|?\s*:?-{3,}/.test(l)).length - 1;
      return sec.blocks.push({ kind: 'table', cols: first.replace(/^\||\|$/g, '').split('|').length, rows });
    }
    const items = group.filter((l) => /^\s*([-*+]|\d+[.)])\s/.test(l));
    if (/^[-*+]\s/.test(first)) {
      return sec.blocks.push({ kind: 'bullets', leadIn: items.every((l) => /^\s*[-*+]\s+\*\*[^*]+\*\*/.test(l)), items: items.length });
    }
    if (/^\d+[.)]\s/.test(first)) return sec.blocks.push({ kind: 'numbered', items: items.length });
    if (first.startsWith('>')) {
      const label = first.replace(/^>\s*/, '').match(/^\*\*([^*]+?):?\*\*/)?.[1];
      sec.blocks.push(label ? { kind: 'callout', label: label.replace(/:$/, '') } : { kind: 'para' });
      if (group.length > 1 || first.replace(/^>\s*\*\*[^*]+\*\*:?/, '').trim()) sec.blocks.push({ kind: 'para' });
      return;
    }
    const bold = first.match(BOLD_ONLY);
    if (bold && isQuestion(bold[1].trim())) return sec.blocks.push({ kind: 'faq' });
    if (bold) {
      sec.blocks.push({ kind: 'callout', label: bold[1].replace(/:$/, '').trim() });
      if (group.length > 1) sec.blocks.push({ kind: 'para' });
      return;
    }
    sec.blocks.push({ kind: 'para' });
  };

  for (const line of lines) {
    const t = line.trim();
    const h = t.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      pushGroup();
      groups.forEach(classify);
      groups.length = 0;
      if (h[1] === '#') continue;
      if (h[1] === '###' && /^\d+[.)]\s|\?$/.test(h[2].replace(/\*\*/g, '').trim())) {
        // "### 1. Question?" FAQ style counts as an FAQ item.
        sections[sections.length - 1].blocks.push({ kind: 'faq' });
        continue;
      }
      if (h[1] === '###') continue;
      sections.push({ heading: h[2].replace(/\*\*/g, '').trim(), blocks: [] });
      continue;
    }
    if (!t) {
      pushGroup();
      continue;
    }
    // A list or table directly after text starts a new block.
    const startsStructure = /^(\||[-*+]\s|\d+[.)]\s|>)/.test(t);
    const prev = current[current.length - 1]?.trim() ?? '';
    const prevStructure = /^(\||[-*+]\s|\d+[.)]\s|>)/.test(prev);
    if (current.length && startsStructure !== prevStructure && !(prev.match(BOLD_ONLY) && !startsStructure)) pushGroup();
    current.push(line);
  }
  pushGroup();
  groups.forEach(classify);
  // An FAQ answer is part of its question, not a separate paragraph.
  for (const s of sections) {
    s.blocks = s.blocks.filter((b, i, arr) => !(b.kind === 'para' && arr[i - 1]?.kind === 'faq' && arr[i - 1] !== b));
  }
  return sections;
}

const closingKey = (heading: string) => CLOSING_ORDER.find((c) => heading.toLowerCase().startsWith(c.toLowerCase()));

/** Reads the template outline produced by sampleDoc.ts into a spec. */
const mostCommon = (values: number[], fallback: number) => {
  const freq = new Map<number, number>();
  values.forEach((n) => freq.set(n, (freq.get(n) || 0) + 1));
  return [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? fallback;
};

/** Median words per body paragraph in the sample outline, from lines like "[2 paragraphs, ~45 words each]". */
export function typicalParaWords(outline: string | null | undefined): number {
  if (!outline) return 0;
  const body = outline.split(/\n## (?:Myth vs Fact|Key Takeaways|Frequently Asked Questions|Final Thoughts|References)/i)[0];
  const values = [...body.matchAll(/^\[\d+ paragraphs?, ~(\d+) words/gm)].map((m) => Number(m[1])).sort((a, b) => a - b);
  return values.length ? values[Math.floor(values.length / 2)] : 0;
}

export function specFromOutline(outline: string | null | undefined, base: SpecBase): LayoutSpec {
  const defaults: LayoutSpec = {
    ...base,
    callouts: ['Clinical Note', 'UK Guidance Note', 'Evidence Note', 'Research Insight'],
    closing: [
      { heading: 'Myth vs Fact', kinds: ['table'] },
      { heading: 'Key Takeaways', kinds: ['bullets'] },
      { heading: 'Frequently Asked Questions', kinds: ['faq'] },
      { heading: 'Final Thoughts', kinds: ['para', 'para'] },
      { heading: 'References', kinds: ['numbered'] },
    ],
    faqCount: 10,
    calloutParas: 2,
    patterns: patternsFromOutline(null),
    referencesHeading: 'References:',
  };
  if (!outline) return defaults;

  const lines = outline.split('\n');
  const callouts = [...new Set(lines.map((l) => l.match(/^\*\*(.+?)\*\*/)?.[1]).filter((x): x is string => Boolean(x)))];
  const calloutRuns: number[] = [];
  const closing: LayoutSpec['closing'] = [];
  let faqCount = defaults.faqCount;
  let referencesHeading = defaults.referencesHeading;
  let inClosing: LayoutSpec['closing'][number] | null = null;

  for (const [i, l] of lines.entries()) {
    const h = l.match(/^##\s+(.*)$/);
    if (h) {
      const key = closingKey(h[1]);
      inClosing = key ? { heading: key, kinds: [] } : null;
      if (inClosing) closing.push(inClosing);
      if (key === 'References') referencesHeading = h[1].trim();
      continue;
    }
    if (l.startsWith('**')) {
      const after = Number(lines[i + 1]?.match(/^\[(\d+) paragraphs?/)?.[1] || 0);
      if (after) calloutRuns.push(after);
      continue;
    }
    const faq = l.match(/^\[(\d+) FAQ items/);
    if (faq) faqCount = Number(faq[1]);
    if (!inClosing) continue;
    const counted = l.match(/^\[Table: \d+ columns? \([^)]*\), (\d+) rows|^\[(?:Bulleted|Numbered) list, (\d+) items/);
    if (counted) inClosing.count = Number(counted[1] || counted[2]);
    const paras = Number(l.match(/^\[(\d+) paragraphs?/)?.[1] || 0);
    inClosing.kinds.push(
      ...(l.startsWith('[Table')
        ? (['table'] as BlockKind[])
        : /^\[Bulleted list/.test(l)
          ? (['bullets'] as BlockKind[])
          : /^\[Numbered list/.test(l)
            ? (['numbered'] as BlockKind[])
            : /FAQ items/.test(l)
              ? (['faq'] as BlockKind[])
              : (Array(paras).fill('para') as BlockKind[]))
    );
  }

  return {
    ...base,
    callouts: callouts.length ? callouts : defaults.callouts,
    closing: closing.length ? closing.map((c) => ({ ...c, kinds: collapse(c.kinds) })) : defaults.closing,
    faqCount,
    calloutParas: mostCommon(calloutRuns, defaults.calloutParas),
    patterns: patternsFromOutline(outline),
    typicalParaWords: typicalParaWords(outline),
    voice: voiceFromOutline(outline),
    evidence: evidenceFromOutline(outline),
    referencesHeading,
  };
}

/** A section's exact blocks in pattern terms; list items split by blank lines count as one list. */
function sectionBlocks(s: Section): { blocks: PatternBlock[]; tableCols?: number; listItems: number; leadIn: boolean } {
  const blocks: PatternBlock[] = [];
  let tableCols: number | undefined;
  let listItems = 0;
  let leadIn = true;
  for (const b of s.blocks) {
    const kind: PatternBlock =
      b.kind === 'callout' ? 'callout' : b.kind === 'table' ? 'table' : b.kind === 'bullets' || b.kind === 'numbered' ? 'list' : 'para';
    if (kind === 'table') tableCols ??= b.cols;
    if (kind === 'list') {
      listItems += b.items || 0;
      leadIn &&= !!b.leadIn;
      if (blocks[blocks.length - 1] === 'list') continue;
    }
    blocks.push(kind);
  }
  return { blocks, tableCols, listItems, leadIn: leadIn && blocks.includes('list') };
}

const LIST_HEADING =
  /side effects?|signs?|symptoms?|ways?|tips|options|types|risks?|benefits?|steps|causes|triggers|strategies|what can you do|how can (you|adults|families)|what (should|can)/i;

/**
 * The body section best suited to become the sample's lead-in list: a plain-paragraph section
 * (no callout or table) whose heading suggests several items, else a plain section mid-article.
 */
export function listCandidate(body: Section[]): string | null {
  const plain = body.filter((s) => s.blocks.length > 0 && s.blocks.every((b) => b.kind === 'para'));
  return (plain.find((s) => LIST_HEADING.test(s.heading)) ?? plain[Math.floor(plain.length / 2)])?.heading ?? null;
}

/** FAQ items and list items collapse to one block per run for comparison. */
function collapse(kinds: BlockKind[]): BlockKind[] {
  return kinds.filter((k, i) => !(k !== 'para' && k === kinds[i - 1]));
}

const describe = (kinds: BlockKind[]) => {
  const parts: string[] = [];
  for (let i = 0; i < kinds.length; ) {
    let n = 1;
    while (kinds[i + n] === kinds[i]) n++;
    parts.push(n > 1 ? `${n} ${KIND_NAMES[kinds[i]]}s` : `a ${KIND_NAMES[kinds[i]]}`);
    i += n;
  }
  return parts.join(', then ') || 'nothing';
};

export function checkLayout(markdown: string, spec: LayoutSpec): LayoutReport {
  const issues: string[] = [];
  const wordCount = countWords(markdown);
  if (wordCount < spec.minWords || wordCount > spec.maxWords) {
    const target = Math.round((spec.minWords + spec.maxWords) / 2);
    issues.push(
      `Word count is ${wordCount} (excluding References) but must be between ${spec.minWords} and ${spec.maxWords}. ` +
        (wordCount > spec.maxWords
          ? `Cut about ${wordCount - target} words by tightening paragraphs, not by removing required sections.`
          : `Add about ${target - wordCount} words of genuinely useful detail.`)
    );
  }

  const sections = parseSections(markdown);
  const body = sections.filter((s) => s.heading && !closingKey(s.heading));

  const usedCallouts = new Set(sections.flatMap((s) => s.blocks.filter((b) => b.kind === 'callout').map((b) => b.label?.toLowerCase())));
  const missing = spec.callouts.filter((c) => !usedCallouts.has(c.toLowerCase()));
  if (missing.length) {
    const calloutPattern = spec.patterns.body.find((p) => p.blocks.includes('callout'));
    issues.push(
      `Add the missing callout block${missing.length > 1 ? 's' : ''} ${missing.map((m) => `**${m}**`).join(', ')}, each in its own body section shaped exactly as: ${
        calloutPattern ? describeBlocks(calloutPattern.blocks) : `the bold label alone on its own line, then ${spec.calloutParas} paragraphs`
      }.`
    );
  }

  // Only the client's callout labels may be used; invented ones ("Safety Note") don't count.
  const allowed = new Set(spec.callouts.map((c) => c.toLowerCase()));
  const invented = [
    ...new Set(
      sections
        .filter((s) => s.heading && !closingKey(s.heading))
        .flatMap((s) => s.blocks.filter((b) => b.kind === 'callout' && b.label && !allowed.has(b.label.toLowerCase())).map((b) => b.label!))
    ),
  ];
  if (invented.length) {
    issues.push(
      `Use only the client's callout labels (${spec.callouts.map((c) => `**${c}**`).join(', ')}), each once. Replace or remove: ${invented
        .map((l) => `**${l}**`)
        .join(', ')}.`
    );
  }

  // Every body section must match one of the sample's section patterns exactly.
  const { intro, body: patterns } = spec.patterns;
  const has = (blocks: PatternBlock[], b: PatternBlock) => blocks.includes(b);
  const plainPattern = [...patterns].filter((p) => !p.blocks.some((b) => b !== 'para')).sort((a, b) => b.count - a.count)[0];
  const targetFor = (blocks: PatternBlock[]): SectionPattern | undefined =>
    (['callout', 'table', 'list'] as PatternBlock[]).map((k) => (has(blocks, k) ? patterns.find((p) => has(p.blocks, k)) : undefined)).find(Boolean) ??
    (['callout', 'table', 'list'].some((k) => has(blocks, k as PatternBlock)) ? undefined : plainPattern);
  if (patterns.length) {
    const wrong: string[] = [];
    const details: string[] = [];
    for (const s of body) {
      const got = sectionBlocks(s);
      const match = patterns.find((p) => p.blocks.join() === got.blocks.join());
      if (!match) {
        const target = targetFor(got.blocks) ?? plainPattern;
        wrong.push(`"${s.heading}" has ${describeBlocks(got.blocks)}; make it ${target ? describeBlocks(target.blocks, target) : 'like the sample'}`);
        continue;
      }
      if (match.tableCols && got.tableCols && got.tableCols !== match.tableCols) {
        details.push(`the table in "${s.heading}" has ${got.tableCols} columns; the sample's has ${match.tableCols}`);
      }
      if (has(match.blocks, 'list') && !match.leadIn && got.leadIn) {
        details.push(
          `the list items in "${s.heading}" must not start with bold text; write them as the sample does${match.plainLeadIn ? ' ("- Term: explanation." in plain text)' : ''}`
        );
      }
      if (match.leadIn && !got.leadIn) {
        details.push(`every bullet in "${s.heading}" must start with a bold lead-in ("- **Lead-in:** explanation.")`);
      }
      if (match.listItems && got.listItems < Math.max(3, match.listItems - 2)) {
        details.push(`the list in "${s.heading}" has ${got.listItems} items; the sample's has ${match.listItems}, so give at least ${Math.max(3, match.listItems - 2)}`);
      }
    }
    if (wrong.length) {
      issues.push(`Every body section must match one of the sample's section patterns exactly (same number of paragraphs in the same places). Fix: ${wrong.join('; ')}.`);
    }
    if (details.length) issues.push(`Match the sample: ${details.join('; ')}.`);

    // Table and list sections appear exactly as often as in the sample.
    for (const kind of ['table', 'list'] as PatternBlock[]) {
      const p = patterns.find((x) => has(x.blocks, kind));
      const n = body.filter((s) => has(sectionBlocks(s).blocks, kind)).length;
      const want = p?.count ?? 0;
      if (n === want) continue;
      const name = kind === 'table' ? 'table section' : 'list section';
      if (n > want) {
        issues.push(
          want
            ? `The sample has exactly ${want} body ${name}${want > 1 ? 's' : ''}; this article has ${n}. Rewrite the extra one${n - want > 1 ? 's' : ''} as ${describeBlocks(plainPattern?.blocks ?? ['para', 'para'])}.`
            : `The sample has no body ${name}; rewrite ${n > 1 ? 'those sections' : 'that section'} as ${describeBlocks(plainPattern?.blocks ?? ['para', 'para'])}.`
        );
      } else if (kind === 'list') {
        const target = listCandidate(body);
        issues.push(
          `The sample has ${want} body list section${want > 1 ? 's' : ''} but this article has ${n}. Convert ${target ? `the body section "${target}"` : 'a body section that covers several items'} into exactly: ${describeBlocks(p!.blocks, p)}. Build the bullets from that section's existing points so the word count stays about the same. Keep its heading.`
        );
      } else {
        issues.push(
          `The sample has ${want} body table section${want > 1 ? 's' : ''} but this article has ${n}. Add one with its own short descriptive "## " heading (e.g. "${p!.example}") containing only ${describeBlocks(p!.blocks, p)}, built from points the article already makes.`
        );
      }
    }
  }
  // Each callout keeps the exact shape it has in the sample (e.g. Research Insight: 2 paragraphs after).
  const shapeIssues: string[] = [];
  for (const s of body) {
    const got = sectionBlocks(s);
    for (const label of s.blocks.filter((b) => b.kind === 'callout' && b.label).map((b) => b.label!)) {
      const own = patterns.find((p) => p.labels.some((l) => l.toLowerCase() === label.toLowerCase()));
      if (own && own.blocks.join() !== got.blocks.join()) {
        shapeIssues.push(`"${s.heading}" holds the **${label}**; in the sample that section is ${describeBlocks(own.blocks, own)}`);
      }
    }
  }
  if (shapeIssues.length) issues.push(`Give each callout's section the same shape as in the sample: ${shapeIssues.join('; ')}.`);

  // The special sections (table, list, callouts) come in the sample's order.
  const sampleOrder = spec.patterns.order;
  if (sampleOrder.length > 1) {
    const known = new Set(sampleOrder.map((x) => x.toLowerCase()));
    const gotOrder = body
      .flatMap((s) => specialsOf(sectionBlocks(s).blocks, s.blocks.filter((b) => b.kind === 'callout').map((b) => b.label || '')))
      .filter((x) => known.has(x.toLowerCase()));
    const name = (x: string) => (x === 'table' ? 'the table section' : x === 'list' ? 'the list section' : `the **${x}**`);
    if (gotOrder.length === sampleOrder.length && gotOrder.join('|').toLowerCase() !== sampleOrder.join('|').toLowerCase()) {
      issues.push(
        `Put the special sections in the same order as the sample: ${sampleOrder.map(name).join(', then ')}. This article has ${gotOrder
          .map(name)
          .join(', then ')}. Fix the order by moving callout blocks (the label and its paragraphs, adapted to fit) into suitable sections, and the table or list section to the matching point. Keep the questions in a sensible reading order: basic questions (what it is, whether it can be done) stay near the start.`
      );
    }
  }
  if (spec.patterns.bodyCount && Math.abs(body.length - spec.patterns.bodyCount) > 2) {
    issues.push(`The sample has ${spec.patterns.bodyCount} body sections; this article has ${body.length}. Use about the same number.`);
  }

  // Title Case as in the sample: short joining words stay lower case ("Eligibility at a Glance").
  const SMALL = /^(a|an|and|as|at|but|by|for|in|nor|of|on|or|the|to|vs)$/i;
  const badHeadings = [
    ...(markdown.match(/^#\s+(.+)$/m) ? [markdown.match(/^#\s+(.+)$/m)![1]] : []),
    ...sections.filter((s) => s.heading).map((s) => s.heading),
  ].filter((h) =>
    // Each part after a colon starts fresh ("Final Thoughts: A Guide").
    h.split(':').some((part) =>
      part
        .trim()
        .split(/\s+/)
        .slice(1, -1) // the first and last words are always capitalised
        .map((w) => w.replace(/[?,.!]/g, ''))
        .some((w) => SMALL.test(w) && /^[A-Z][a-z]*$/.test(w))
    )
  );
  if (badHeadings.length) {
    issues.push(
      `Use the sample's Title Case: keep short joining words (a, an, and, at, for, in, of, on, or, the, to) lower case unless they start the heading. Fix: ${badHeadings.map((h) => `"${h}"`).join('; ')}.`
    );
  }

  if (intro) {
    const got = sectionBlocks(sections[0]).blocks;
    if (got.join() !== intro.join()) {
      issues.push(`Under the title, before the first "## " heading, write exactly ${describeBlocks(intro)} (found ${describeBlocks(got)}).`);
    }
  }

  // Closing sections: presence, order and exact contents.
  const found = sections.filter((s) => closingKey(s.heading));
  const foundKeys = found.map((s) => closingKey(s.heading));
  const expectedKeys = spec.closing.map((c) => c.heading);
  if (expectedKeys.join('|') !== foundKeys.join('|')) {
    issues.push(`The closing sections must be exactly, in this order: ${expectedKeys.join(' -> ')}. Found: ${foundKeys.join(' -> ') || 'none'}.`);
  }
  for (const exp of spec.closing) {
    const sec = found.find((s) => closingKey(s.heading) === exp.heading);
    if (!sec) continue;
    const got = collapse(sec.blocks.map((b) => b.kind));
    if (got.join(',') !== exp.kinds.join(',')) {
      issues.push(`The "${exp.heading}" section must contain only ${describe(exp.kinds)}, like the sample. It currently has ${describe(got)}.`);
    }
    if (exp.heading === 'Final Thoughts' && !/^Final Thoughts:\s*\S.*\?$/.test(sec.heading)) {
      issues.push(`Title the Final Thoughts section "Final Thoughts: <the reader's question>?", like the sample.`);
    }
    if (exp.count && exp.heading === 'References') {
      const n = sec.blocks.filter((b) => b.kind === 'numbered').reduce((t, b) => t + (b.items || 0), 0);
      if (n > exp.count) issues.push(`Use ${exp.count} references, as in the sample (found ${n}). Keep the ${exp.count} that support the article best.`);
    }
    if (exp.count && (exp.heading === 'Myth vs Fact' || exp.heading === 'Key Takeaways')) {
      const n =
        exp.heading === 'Myth vs Fact'
          ? sec.blocks.find((b) => b.kind === 'table')?.rows ?? 0
          : sec.blocks.filter((b) => b.kind === 'bullets').reduce((t, b) => t + (b.items || 0), 0);
      if (Math.abs(n - exp.count) > 1) {
        issues.push(
          `Give "${exp.heading}" ${exp.count} ${exp.heading === 'Myth vs Fact' ? 'myth and fact rows' : 'bullet points'}, as in the sample (found ${n}).`
        );
      }
    }
    if (exp.heading === 'Frequently Asked Questions') {
      const n = sec.blocks.filter((b) => b.kind === 'faq').length;
      if (n !== spec.faqCount) {
        issues.push(`Write exactly ${spec.faqCount} FAQs, each as "**N. Question?**" on one line with the answer on the next line. Found ${n}.`);
      }
    }
  }

  const refsMatch = markdown.match(/^#{1,3}\s+References:?\s*$([\s\S]*)/im);
  const refs = refsMatch ? refsMatch[1].split('\n').filter((l) => /^\s*\d+[.)]\s/.test(l)) : [];
  if (refs.length < spec.minReferences) {
    issues.push(`Give at least ${spec.minReferences} numbered references (found ${refs.length}), each a real source from the research pack.`);
  }
  if (spec.noDoiLinks && refs.some((r) => /doi\.org\//i.test(r))) {
    issues.push('References must use direct article or source links, not doi.org links (short Harvard rule).');
  }
  const urls = refs.map((r) => r.match(/https?:\/\/\S+/)?.[0]?.replace(/[).,]+$/, '')).filter(Boolean);
  if (new Set(urls).size < urls.length) issues.push('Remove duplicate references (the same URL appears more than once).');
  if (spec.approvedSources?.length) {
    const outside = refs.filter((r) => {
      const url = r.match(/https?:\/\/\S+/)?.[0]?.replace(/[).,]+$/, '');
      return !url || !isApproved(url, spec.approvedSources!);
    });
    if (outside.length) {
      issues.push(
        `Every reference must be one of the approved references (client-approved sites only). Replace or remove: ${outside
          .map((r) => r.replace(/^\s*\d+[.)]\s*/, '').slice(0, 120))
          .join(' | ')}`
      );
    }
    // One reference from each approved site that has a checked reference, up to the reference count.
    const sites = spec.referenceSites || [];
    const usedSites = new Set(urls.map((u) => siteOf(u!, spec.approvedSources!)).filter(Boolean));
    const missingSites = sites.filter((s) => !usedSites.has(s));
    const need = Math.min(sites.length, Math.max(spec.minReferences, refs.length));
    if (usedSites.size < need && missingSites.length) {
      issues.push(
        `Spread the references over the approved websites: add one approved reference from each of ${missingSites.join(', ')} (replacing a second reference from a website already used).`
      );
    }
  }

  if (spec.internalLinkUrls.length) {
    const finalThoughts = markdown.match(/^##\s+Final Thoughts[^\n]*\n([\s\S]*?)(?=^##\s)/im)?.[1] || '';
    const missingLinks = spec.internalLinkUrls.filter((u) => !finalThoughts.includes(u));
    if (missingLinks.length) {
      issues.push(`Include the required internal link(s) inside a natural sentence in Final Thoughts: ${missingLinks.join(', ')}.`);
    }
  }

  issues.push(...contentIssues(markdown, spec.typicalParaWords, { strictQuality: spec.quality }));
  const keyword = focusKeywordIssue(markdown, spec.focusKeyword);
  if (keyword) issues.push(keyword);
  const coverage = coverageIssue(markdown, spec.mustCover || [], spec.topic);
  if (coverage) issues.push(coverage);
  if (spec.evidence) issues.push(...evidenceIssues(markdown, spec.evidence));
  const voice = voiceIssue(markdown, spec.voice ?? null);
  if (voice) issues.push(voice);
  const youSections = spec.youPerSection ? youSectionIssue(markdown, spec.youPerSection) : null;
  if (youSections) issues.push(youSections);
  if (spec.quality) issues.push(...qualityIssues(markdown));
  return { wordCount, issues };
}

const STOPWORDS = new Set(
  'a an the and or but of to in on for with is are be can may might does do not it its this that these those you your what how as at by from than more about have has if which who when would should could there their they them so such was were been being into also only'.split(
    ' '
  )
);
const contentWords = (s: string) =>
  new Set((s.toLowerCase().match(/[a-z]+/g) ?? ([] as string[])).filter((w) => w.length > 2 && !STOPWORDS.has(w)).map((w) => w.replace(/s$/, '')));

/**
 * Content quality checks on the body (before the closing sections): the same point repeated in
 * different sections, too many "Ask your practitioner" sentences instead of answers, and Evidence
 * or Research callouts that describe studies without any figures.
 */
export function contentIssues(markdown: string, typicalParaWords = 0, opts: { strictQuality?: boolean } = {}): string[] {
  const issues: string[] = [];
  const body = markdown.replace(/\r\n/g, '\n').split(/\n(?=##\s+(Myth vs Fact|Key Takeaways|Frequently Asked Questions|Final Thoughts|References))/i)[0];
  const sections = body.split(/\n(?=##\s)/).map((s) => ({
    heading: s.match(/^##\s+(.*)/)?.[1]?.trim() || 'Introduction',
    text: s
      .split('\n')
      .filter((l) => !/^#{1,3}\s|^\s*\|/.test(l))
      .join('\n'),
  }));

  // The same point made in two different sections.
  const sentences = sections.flatMap((s, i) =>
    s.text
      .replace(/\*\*[^*]+\*\*\n/g, '')
      .split(/(?<=[.?!])\s+|\n+/)
      .map((t) => ({ i, heading: s.heading, text: t.replace(/^[-*]\s+/, '').replace(/\*\*/g, '').trim(), words: contentWords(t) }))
      .filter((t) => t.words.size >= 5)
  );
  const repeats: string[] = [];
  for (let a = 0; a < sentences.length && repeats.length < 6; a++) {
    for (let b = a + 1; b < sentences.length; b++) {
      const x = sentences[a];
      const y = sentences[b];
      if (x.i === y.i) continue;
      const shared = [...x.words].filter((w) => y.words.has(w)).length;
      if (shared / (x.words.size + y.words.size - shared) >= 0.4) {
        const cut = (t: string) => (t.length > 80 ? `${t.slice(0, 80)}…` : t);
        repeats.push(`"${cut(x.text)}" ("${x.heading}") repeats "${cut(y.text)}" ("${y.heading}")`);
        break;
      }
    }
  }
  if (repeats.length) {
    issues.push(
      `Say each point once. These sentences repeat a point already made in another section; keep it where it fits best and replace the repeat with new, useful information from the research: ${repeats.join('; ')}.`
    );
  }

  // Too many sentences that send the reader to "ask" instead of informing them.
  const all = sections
    .flatMap((s) => s.text.split(/(?<=[.?!])\s+|\n+/))
    .map((t) => t.replace(/^[-*]\s+/, '').replace(/\*\*[^*]*\*\*:?\s*/g, '').trim())
    .filter((t) => /[a-z]/i.test(t));
  const asks = all.filter((t) => /^(Ask|You (can|could|may want to|might) ask|It is worth asking)\b/i.test(t)).length;
  // With the stricter quality checks on (quality.ts), they report deferrals and caveats instead.
  if (!opts.strictQuality && asks > Math.max(6, all.length * 0.06)) {
    issues.push(
      `${asks} sentences tell the reader to ask the practitioner. Keep at most ${Math.max(4, Math.floor(all.length * 0.04))}; replace the others with the actual information (what the evidence shows, typical numbers, who it suits, what to expect).`
    );
  }

  // Over-hedging: repeating what is not known instead of telling the reader what is.
  const HEDGE =
    /\b(does not establish|do not establish|did not establish|not established|cannot (?:be )?guarantee[d]?|cannot be promised|cannot (?:confirm|predict|establish|identify|show|tell)|cannot be predicted|not necessarily|remains? uncertain|evidence is limited|limited evidence|little (?:published )?research|is not (?:yet )?known|no (?:reliable|direct) (?:figures|evidence))\b/gi;
  const hedges: string[] = body.match(HEDGE) ?? [];
  const longSentences = all.filter((t) => t.split(/\s+/).length > 4).length;
  if (!opts.strictQuality && hedges.length > Math.max(6, longSentences * 0.05)) {
    const top = Object.entries(
      hedges.reduce<Record<string, number>>((m, h) => ((m[h.toLowerCase()] = (m[h.toLowerCase()] || 0) + 1), m), {})
    )
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([h, n]) => `"${h}" x${n}`);
    issues.push(
      `The article says what is not known ${hedges.length} times (${top.join(', ')}). Keep at most ${Math.max(
        4,
        Math.floor(longSentences * 0.03)
      )}: state each limitation once where it matters most, and elsewhere tell the reader what the evidence does show and what happens in practice.`
    );
  }

  // Evidence and research callouts must describe studies with figures.
  const callouts = [...body.matchAll(/^\*\*([^*\n]*(Evidence|Research)[^*\n]*)\*\*:?\s*\n([\s\S]*?)(?=\n\*\*[^*\n]+\*\*:?\s*\n|\n##\s|$)/gim)];
  const vague = callouts.filter((m) => !/\d/.test(m[3])).map((m) => m[1].trim());
  if (vague.length) {
    issues.push(
      `The ${vague.join(' and ')} callout${vague.length > 1 ? 's' : ''} must describe the study with figures from the research: year, number of participants, protocol and main result (e.g. "a 2017 study of 34 people, 7 treated on the arms, four weekly sessions").`
    );
  }

  // Paragraphs much shorter than the sample's make sections read thin.
  if (typicalParaWords) {
    const min = Math.round(typicalParaWords * 0.6);
    const thin = sections
      .filter((s) => s.heading !== 'Introduction')
      .map((s) => {
        // Each run of paragraphs (before and after a callout label) is judged on its own.
        const runs = s.text.split(/^\*\*[^*\n]+\*\*:?[ \t]*$/m).map((run) =>
          run
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter((p) => p && !/^[-*]\s/.test(p))
        );
        const avgs = runs
          .filter((r) => r.length)
          .map((r) => r.reduce((n, p) => n + (p.match(/\S+/g) || []).length, 0) / r.length);
        return { heading: s.heading, avg: Math.round(avgs.length ? Math.min(...avgs) : 0) };
      })
      .filter((x) => x.avg > 0 && x.avg < min);
    if (thin.length) {
      issues.push(
        `Paragraphs in the sample run about ${typicalParaWords} words. These sections are too thin; expand each paragraph to roughly ${typicalParaWords} words with useful facts from the research (not filler or repetition), then trim elsewhere if the word count goes over: ${thin
          .map((t) => `"${t.heading}" (~${t.avg} words per paragraph)`)
          .join('; ')}.`
      );
    }
  }
  return issues;
}

/** Plain text of a paragraph: links and bold markers removed, so "[keyword](url)" still counts. */
const plainText = (t: string) => t.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\*\*/g, '').replace(/\s+/g, ' ');

/** The focus keyword must appear word for word in the second paragraph of Final Thoughts (or its only one). */
export function focusKeywordIssue(markdown: string, keyword?: string): string | null {
  const k = keyword?.trim();
  if (!k) return null;
  const section = markdown.replace(/\r\n/g, '\n').match(/^##\s+Final Thoughts[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/im)?.[1];
  if (section === undefined) return null;
  const paras = section.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p && !/^(#|\||[-*+]\s)/.test(p));
  const target = paras[1] ?? paras[0] ?? '';
  const norm = (t: string) => plainText(t).toLowerCase().replace(/[’']/g, "'");
  if (norm(target).includes(norm(k))) return null;
  return `Use the focus keyword "${k}" word for word, in a natural sentence, in the second paragraph of Final Thoughts. Keep the rest of that paragraph's meaning and length.`;
}

/** Instructions for one correction pass. */
export function correctionPrompt(
  markdown: string,
  issues: string[],
  spec: LayoutSpec,
  sources: { title: string; url: string; citation?: string }[] = [],
  research?: string
): string {
  const facts = research ? `\nRESEARCH FACTS (figures, named guidance and answers to use for article-wide problems):\n${research.slice(0, 12000)}\n` : '';
  const sourceList = sources.length
    ? `\nIf a reference must be added or corrected, use ONLY these verified sources. Copy the "Cite as" text exactly; never guess authors, years or journals:\n${sources
        .map((s) => (s.citation ? `- Cite as: ${s.citation}` : `- ${s.title}. ${s.url}`))
        .join('\n')}\n`
    : '\nDo not invent references; if none can be added from the article itself, leave the list as it is.\n';
  const noPadding =
    '\nNever list the same source (same URL) twice to reach a reference count. If there are not enough distinct sources, leave the list shorter.\n';
  return `You are the final editor. The article below must match the client's approved sample layout and word range, but it has these problems:

${issues.map((i, n) => `${n + 1}. ${i}`).join('\n')}

Fix EVERY problem in the list: structure problems are as important as the word count, so do not skip any. For a problem that names sections, change those sections. For an article-wide problem (too few figures, guidance not named, references not described in the text, missing reader questions, the "you" voice), edit the body sections where that content fits best, using the verified sources and research facts below; replace weaker or repeated sentences rather than adding length, so the word count stays in range. Keep the closing sections' tables, lists and FAQ format, the headings, the section order and the layout exactly as they are, and add no claim that the sources do not support.${sourceList}${noPadding}
${patternsText(spec.patterns)}

Target length: ${spec.minWords} to ${spec.maxWords} words, excluding the References section. Count carefully.
Output the COMPLETE corrected article in Markdown and nothing else: no notes, no explanation.
${facts}
ARTICLE:
${markdown}`;
}

const normaliseUrl = (u: string) => u.replace(/[).,;]+$/, '').replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/i, '').toLowerCase();

/** Removes repeated sources from the numbered References list (same URL), renumbers it and uses the sample's heading text. */
export function dedupeReferences(markdown: string, heading?: string): string {
  const m = markdown.match(/^(#{1,3}\s+References:?\s*\n)([\s\S]*)$/im);
  if (!m || m.index === undefined) return markdown;
  const seen = new Set<string>();
  let n = 0;
  const lines = m[2].split('\n').flatMap((line) => {
    const item = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (!item) return [line];
    const url = item[1].match(/https?:\/\/\S+/)?.[0];
    if (url) {
      const key = normaliseUrl(url);
      if (seen.has(key)) return [];
      seen.add(key);
    }
    return [`${++n}. ${item[1]}`];
  });
  const head = heading ? m[1].replace(/References:?/i, heading) : m[1];
  return markdown.slice(0, m.index) + head + lines.join('\n');
}

export interface FinalizeResult extends LayoutReport {
  article: string;
  passes: number;
  /** Problems found before any correction. */
  initialIssues: string[];
}

/**
 * Checks the article and runs up to `maxPasses` correction passes, keeping whichever version has
 * the fewest problems, so a bad pass can never make the result worse.
 */
export async function finalizeArticle(
  markdown: string,
  spec: LayoutSpec,
  fix: (prompt: string) => Promise<string>,
  opts: { maxPasses?: number; sources?: { title: string; url: string; citation?: string }[]; research?: string } = {}
): Promise<FinalizeResult> {
  const score = (r: LayoutReport) =>
    r.issues.length * 1000 + Math.max(0, r.wordCount - spec.maxWords, spec.minWords - r.wordCount);
  const initialIssues = checkLayout(markdown, spec).issues;
  const start = dedupeReferences(markdown, spec.referencesHeading);
  let best = { article: start, ...checkLayout(start, spec) };
  let passes = 0;
  // Up to 3 passes, plus up to 2 more while each pass is still making the article better.
  const base = opts.maxPasses ?? 3;
  const limit = opts.maxPasses ?? 5;
  let improved = true;

  while (best.issues.length && passes < limit && (passes < base || improved)) {
    passes++;
    improved = false;
    const revised = dedupeReferences((await fix(correctionPrompt(best.article, best.issues, spec, opts.sources, opts.research))).trim(), spec.referencesHeading);
    // A pass that drops most of the article is a failed pass, not a shorter article.
    if (!revised || countWords(revised) < spec.minWords * 0.6) continue;
    const report = checkLayout(revised, spec);
    if (score(report) < score(best)) {
      best = { article: revised, ...report };
      improved = true;
    }
  }
  return { ...best, passes, initialIssues };
}
