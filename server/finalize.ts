// The final step: rebuild the draft on the client's sample layout, check it, and correct it.
import { generate, type ModelInfo } from './llm';
import { wordRange, type GuidelineInput } from './guidelines';
import { checkLayout, dedupeReferences, finalizeArticle, specFromOutline } from './layoutCheck';
import { blueprintFromOutline, buildFromBlueprint, fillPrompt } from './skeleton';
import { checklistFromBrief } from './coverage';
import { DEFAULT_EVIDENCE } from './evidence';
import { siteOf } from './references';
import { YOU_PER_SECTION } from './voice';
import { exactTitle, withExactTitle } from './quality';

export interface FinalizeInput {
  article: string;
  profile: GuidelineInput | null;
  targetWordCount?: number;
  sources?: unknown;
  approvedSources?: unknown;
  brief?: unknown;
  topic?: unknown;
  /** The title the user typed; the H1 is set to it exactly. */
  title?: unknown;
  keyword?: unknown;
}

export async function runFinalize(
  info: ModelInfo,
  input: FinalizeInput,
  opts: { approvedReferenceCheck: boolean; timeoutMs: number }
) {
  const { article, profile } = input;
  const brief = typeof input.brief === 'string' ? input.brief : '';
  const topic = typeof input.topic === 'string' ? input.topic : '';
  // The H1 is exactly the title the user typed (first line of the topic box).
  const articleTitle = exactTitle(typeof input.title === 'string' && input.title.trim() ? input.title : topic);

  const [minWords, maxWords] = wordRange(profile, Number(input.targetWordCount) || 0);
  const spec = specFromOutline(profile?.sampleOutline, {
    minWords,
    maxWords,
    minReferences: profile?.referenceCount || 5,
    noDoiLinks: (profile?.referenceStyle ?? 'harvard_short') === 'harvard_short',
    internalLinkUrls: (profile?.internalLinks.match(/https?:\/\/[^\s|)]+/g) || []).map((u) => u.replace(/[.,]+$/, '')),
  });
  // Real articles are always held to an evidence bar: the sample's, or a sensible default.
  spec.evidence ??= DEFAULT_EVIDENCE;
  spec.youPerSection = YOU_PER_SECTION;
  spec.quality = true;
  spec.mustCover = checklistFromBrief(brief);
  spec.focusKeyword = typeof input.keyword === 'string' ? input.keyword.trim().slice(0, 120) : '';
  spec.topic = topic;
  const validSources = Array.isArray(input.sources)
    ? input.sources
        .filter((s: any) => typeof s?.url === 'string')
        // Short Harvard forbids doi.org links; sources still on doi.org (not in PubMed) are not offered as references.
        .filter((s: any) => !(spec.noDoiLinks && /^https?:\/\/(dx\.)?doi\.org\//i.test(s.url)))
        .map((s: any) => ({
          title: String(s.title || s.url),
          url: s.url as string,
          citation: typeof s.citation === 'string' ? (s.citation as string) : undefined,
        }))
    : [];
  const approved =
    opts.approvedReferenceCheck && Array.isArray(input.approvedSources)
      ? (input.approvedSources.filter((s: unknown) => typeof s === 'string') as string[])
      : [];
  if (approved.length) {
    spec.approvedSources = approved;
    // Only as many references as the approved sites could provide.
    spec.minReferences = Math.min(spec.minReferences, validSources.length);
    // Approved sites that have a checked reference: the references must include one from each.
    spec.referenceSites = approved.filter((a) => validSources.some((s) => siteOf(s.url, approved) === a));
  }

  const deadline = AbortSignal.timeout(opts.timeoutMs);
  const complete = async (prompt: string, temperature = 0.3) => (await generate(info, { prompt, temperature, signal: deadline })).text;

  // With a sample, rebuild the draft on the sample's exact blueprint first, so the layout matches by
  // construction. The checks and correction passes below then deal with wording and length.
  let draft = article;
  let builtFromSample = false;
  const bp = blueprintFromOutline(profile?.sampleOutline);
  let fill: Parameters<typeof fillPrompt>[0] | null = null;
  if (bp) {
    fill = {
      bp,
      draft: article,
      minWords,
      maxWords,
      sampleWords: profile?.sampleWordCount,
      rules: profile?.writingRules,
      internalLinks: profile?.internalLinks,
      sources: validSources,
      voice: spec.voice,
      evidence: spec.evidence,
      checklist: spec.mustCover,
      focusKeyword: spec.focusKeyword,
      referenceSites: spec.referenceSites,
      research: brief ? brief.slice(0, 16000) : undefined,
      title: articleTitle,
    };
    const built = await buildFromBlueprint(
      bp,
      (only, written) => fillPrompt(fill!, only, written),
      (prompt) => complete(prompt, 0.2)
    );
    if (!('problems' in built)) {
      draft = built.article;
      builtFromSample = true;
    } else {
      console.warn('Could not fit the article to the sample blueprint:', built.problems.slice(0, 5).join(' | '));
    }
  }

  draft = withExactTitle(draft, articleTitle);
  let final = await finalizeArticle(draft, spec, (prompt) => complete(prompt), {
    sources: validSources,
    research: brief || undefined,
  });
  if (bp && builtFromSample && final.issues.length) {
    const score = (r: { issues: string[]; wordCount: number }) =>
      r.issues.length * 1000 + Math.max(0, r.wordCount - spec.maxWords, spec.minWords - r.wordCount);
    for (let round = 0; round < 2 && final.issues.length; round++) {
      const current = final;
      const refill = await buildFromBlueprint(
        bp,
        (only, written) => fillPrompt({ ...fill!, draft: current.article, fixes: current.issues }, only, written),
        (prompt) => complete(prompt, 0.2)
      );
      if ('problems' in refill) break;
      const refilled = withExactTitle(dedupeReferences(refill.article, spec.referencesHeading), articleTitle);
      const report = checkLayout(refilled, spec);
      if (score(report) >= score(current)) break;
      final = { ...current, article: refilled, issues: report.issues, wordCount: report.wordCount, passes: current.passes + 1 };
    }
  }
  final = { ...final, article: withExactTitle(final.article, articleTitle) };
  return { ...final, builtFromSample, range: [minWords, maxWords] as [number, number], model: info.id };
}
