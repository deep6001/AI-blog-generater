// Article quality: the exact title the user typed, clinical depth, no repetition and easy reading.

/**
 * The article's title, exactly as the user typed it: the first line of the topic box, without a
 * list number ("349. ") or a "Title:" label. Later lines (descriptions, notes) are not part of it.
 */
export function exactTitle(topic: string | undefined): string {
  const first = (topic || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  return first
    .replace(/^(?:title\s*:\s*)/i, '')
    .replace(/^\d{1,4}[.)]\s+/, '')
    .replace(/^#+\s*/, '')
    .trim();
}

/** Puts the exact title in the article's H1, replacing whatever the writer chose. */
export function withExactTitle(markdown: string, title: string): string {
  if (!title) return markdown;
  return /^#\s+.*$/m.test(markdown) ? markdown.replace(/^#\s+.*$/m, `# ${title}`) : `# ${title}\n\n${markdown}`;
}

/** Writing rules for depth, safety, no repetition and easy reading. Used by every writing step. */
export const QUALITY_RULES = [
  'Clinical depth: give the concrete details the research provides: usual doses and when or how to take them, how long things take (in days or weeks), which tests or checks are done and how often, figures and thresholds, and named UK guidance. State the usual practice plainly (e.g. "liver blood tests are usually done every 2 weeks for the first 3 months, then monthly"), then say it can be adjusted. Never replace a fact with "your team will decide" or "your team will set a schedule".',
  'Safety: give the warning signs once, in one place, each with exactly what to do (call 999 or go to A&E, call NHS 111, or contact the team the same day). Include safety measures the research mentions (e.g. a steroid emergency card, sick-day rules, interactions to avoid).',
  'Practical guidance: give steps the reader can act on (how to prepare, how to take or do it, what to record, what to bring, what to avoid and for how long).',
  'No repetition: each fact, piece of advice, warning and caveat appears in ONE section only. Decide which section owns each subject (e.g. missed doses, monitoring, warning signs, side effects) and do not cover it again elsewhere. FAQs answer questions the body did not answer, or add new detail; Myth vs Fact does not restate FAQ answers.',
  'Advice to contact a professional ("ask your pharmacist", "speak to your team") at most 6 times in the whole article, only where the reader really needs to act. Do not end paragraphs with generic deferrals.',
  'Mention limits of the evidence ("small study", "cannot predict your result") at most 3 times in the whole article, where they matter most.',
  'Easy reading: short sentences (average 15 to 18 words, rarely over 25), one idea per sentence, everyday words and active voice. Explain each medical term in plain words the first time it appears.',
];

const DEFERRAL =
  /\b(?:ask|speak to|speak with|talk to|talk with|check with|contact|tell|discuss (?:this |it )?with|seek advice from)\s+(?:your|a|the)\s+(?:\w+\s+)?(?:team|doctor|gp|pharmacist|prescriber|specialist|clinician|surgeon|consultant|midwife|nurse|optometrist|ophthalmologist)s?\b|\byour (?:\w+ )?(?:team|prescriber|clinician|specialist|doctor|surgeon) (?:will|can|may) (?:set|decide|advise|explain|consider|tell you|review)\b/gi;
const CAVEAT =
  /\b(?:cannot|can't|does not|do not|did not|doesn't|don't) (?:predict|guarantee|establish|prove|confirm|tell you)\b|\bcannot be (?:predicted|guaranteed|promised)\b|\bnot (?:yet )?(?:established|known)\b|\bremains? uncertain\b|\b(?:evidence is limited|limited evidence)\b|\bnot necessarily\b|\bmay differ\b|\bnot (?:be )?(?:suitable|right) for everyone\b|\bdepends? on your (?:circumstances|situation|diagnosis|individual)\b|\b(?:for|in) your (?:individual )?circumstances\b/gi;

const STOP = new Set(
  `a an and are as at be been but by can could do does for from has have how i if in into is it its may might more most no not of on or so such than that the their them then there these they this to too was we were what when which who why will with would you your yours yourself also about after any some other only very just because while`.split(
    /\s+/
  )
);
const stem = (w: string) => w.slice(0, 5);

interface Sentence {
  section: string;
  text: string;
  words: number;
  terms: Set<string>;
}

/** Sentences of the article by section: prose, list items and FAQ answers. Tables, headings, labels and References are left out. */
export function articleSentences(markdown: string): Sentence[] {
  const out: Sentence[] = [];
  markdown
    .replace(/\r\n/g, '\n')
    .split(/^(?=##\s)/m)
    .forEach((part, i) => {
      const section = i === 0 ? 'Introduction' : part.match(/^##\s+(.+)$/m)?.[1]?.trim() || '';
      if (!section || /^References\b/i.test(section)) return;
      for (const raw of part.split('\n')) {
        const line = raw.trim();
        if (!line || /^(#|\|)/.test(line) || /^\*\*[^*]+\*\*:?$/.test(line)) continue;
        const text = line
          .replace(/^([-*+]|\d+[.)])\s+/, '')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .replace(/\*\*/g, '');
        for (const s of text.split(/(?<=[.!?])\s+(?=[A-Z“"‘'(])/)) {
          const words = (s.match(/[A-Za-z0-9’'%-]+/g) || []).map((w) => w.toLowerCase());
          if (words.length < 4) continue;
          const terms = new Set(words.filter((w) => w.length > 2 && !STOP.has(w)).map(stem));
          out.push({ section, text: s.trim(), words: words.length, terms });
        }
      }
    });
  return out;
}

const jaccard = (a: Set<string>, b: Set<string>) => {
  let both = 0;
  for (const x of a) if (b.has(x)) both++;
  return both / (a.size + b.size - both || 1);
};

/** Pairs of sentences in different sections that say nearly the same thing. Key Takeaways (a summary by design) is left out. */
export function repeatedSentences(markdown: string, threshold = 0.55): [Sentence, Sentence][] {
  const ss = articleSentences(markdown).filter((s) => s.terms.size >= 5 && !/^Key Takeaways/i.test(s.section));
  const pairs: [Sentence, Sentence][] = [];
  for (let i = 0; i < ss.length; i++)
    for (let j = i + 1; j < ss.length; j++)
      if (ss[i].section !== ss[j].section && jaccard(ss[i].terms, ss[j].terms) >= threshold) pairs.push([ss[i], ss[j]]);
  return pairs;
}

export const QUALITY_LIMITS = { deferrals: 6, caveats: 3, longSentence: 25, longSentences: 5, averageWords: 20 };

const short = (t: string, n = 90) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** Repetition, generic deferrals and caveats, and hard-to-read sentences. Each issue says where and what to change. */
export function qualityIssues(markdown: string): string[] {
  const issues: string[] = [];
  const L = QUALITY_LIMITS;
  const sentences = articleSentences(markdown);

  // Repeats within the main sections are reported by contentIssues (layoutCheck.ts); this adds repeats
  // that involve the closing sections (FAQs, Final Thoughts), which it does not look at.
  const CLOSING = /^(Myth vs Fact|Frequently Asked Questions|Final Thoughts)/i;
  const repeats = repeatedSentences(markdown).filter(([x, y]) => CLOSING.test(x.section) || CLOSING.test(y.section));
  if (repeats.length) {
    issues.push(
      `Remove repetition: these sentences say nearly the same thing in different sections. Keep each point in the one section where it fits best and replace the repeat with new, specific information (a figure, a timeline, a practical step): ${repeats
        .slice(0, 5)
        .map(([a, b]) => `"${short(a.text)}" (${a.section}) / "${short(b.text)}" (${b.section})`)
        .join('; ')}.`
    );
  }

  const count = (re: RegExp) => sentences.filter((s) => new RegExp(re.source, 'i').test(s.text));
  const deferrals = count(DEFERRAL);
  if (deferrals.length > L.deferrals) {
    const where = [...new Set(deferrals.map((s) => s.section))];
    issues.push(
      `Too many generic "ask your team / speak to your pharmacist" lines (${deferrals.length}; at most ${L.deferrals}). Keep them only where the reader must act, and replace the rest with the concrete fact the research gives (the usual dose, schedule, test or timeline). Sections: ${where
        .slice(0, 10)
        .map((h) => `"${h}"`)
        .join(', ')}.`
    );
  }
  const caveats = count(CAVEAT);
  if (caveats.length > L.caveats) {
    issues.push(
      `Too many caveats such as "cannot predict" or "depends on your circumstances" (${caveats.length}; at most ${L.caveats}). Keep the ones that matter most and replace the rest with useful information. Sections: ${[...new Set(caveats.map((s) => s.section))]
        .slice(0, 10)
        .map((h) => `"${h}"`)
        .join(', ')}.`
    );
  }

  const long = sentences.filter((s) => s.words > L.longSentence);
  const average = sentences.length ? sentences.reduce((n, s) => n + s.words, 0) / sentences.length : 0;
  if (long.length > L.longSentences || average > L.averageWords) {
    issues.push(
      `Make it easier to read: use short sentences (average 15 to 20 words, none over ${L.longSentence}); the average is ${average.toFixed(1)} words${
        long.length ? ` and ${long.length} sentences are over ${L.longSentence} words. Split these: ${long.slice(0, 5).map((s) => `"${short(s.text, 70)}" (${s.section})`).join('; ')}` : ''
      }.`
    );
  }
  return issues;
}
