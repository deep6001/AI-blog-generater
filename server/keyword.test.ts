import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLayout, focusKeywordIssue, specFromOutline } from './layoutCheck';

const article = (second: string) => `# Title?

Intro.

## Final Thoughts: Is It Right for You?

Your first closing paragraph about choices and recovery.

${second}

## References:

1. NHS (2024) X. Available at: https://www.nhs.uk/x
`;

test('the focus keyword must be in the second paragraph of Final Thoughts', () => {
  assert.equal(focusKeywordIssue(article('Speak to your midwife about forceps delivery recovery and what to expect.'), 'forceps delivery recovery'), null);
  assert.match(
    focusKeywordIssue(article('Speak to your midwife about what to expect.'), 'forceps delivery recovery')!,
    /focus keyword "forceps delivery recovery" word for word[\s\S]*second paragraph of Final Thoughts/
  );
});

test('case, bold and links around the keyword still count; the first paragraph does not', () => {
  assert.equal(focusKeywordIssue(article('Book a review on [Forceps Delivery Recovery](https://clinic.example/x) today.'), 'forceps delivery recovery'), null);
  assert.equal(focusKeywordIssue(article('Ask about **forceps delivery recovery** at your check.'), 'forceps delivery recovery'), null);
  const inFirstOnly = article('Speak to your midwife.').replace('Your first closing paragraph', 'Forceps delivery recovery is your first closing paragraph');
  assert.ok(focusKeywordIssue(inFirstOnly, 'forceps delivery recovery'), 'it must be the second paragraph');
});

test('no keyword or no Final Thoughts section means no check, and checkLayout reports it', () => {
  assert.equal(focusKeywordIssue(article('Anything.'), ''), null);
  assert.equal(focusKeywordIssue('# T\n\nNo closing section.', 'x'), null);
  const spec = specFromOutline(null, { minWords: 0, maxWords: 99999, minReferences: 0, noDoiLinks: false, internalLinkUrls: [] });
  spec.focusKeyword = 'forceps delivery recovery';
  assert.match(checkLayout(article('Speak to your midwife.'), spec).issues.join('\n'), /focus keyword "forceps delivery recovery"/);
});

test('every section must say "you" at least 4 times; References are not counted', async () => {
  const { youCounts, youSectionIssue } = await import('./voice');
  const md = `# Title

You may notice that your eyes change, and you can ask your surgeon.

## Recovery

Recovery takes time. Your vision may blur.

## References

1. NHS (2024) X. Available at: https://www.nhs.uk/x
`;
  assert.deepEqual(youCounts(md).map((c) => [c.section, c.count]), [['Introduction', 4], ['Recovery', 1]]);
  assert.match(youSectionIssue(md)!, /Too few in: "Recovery" \(1\)/);
  assert.equal(youSectionIssue(md.replace('Recovery takes time.', 'You will heal, you can rest and your eye settles.')), null);
});

test('references are spread over the approved sites, moving PubMed studies to PMC or publisher pages', async () => {
  const { spreadAcrossSites } = await import('./references');
  const approved = ['https://www.nhs.uk', 'https://www.mdpi.com', 'https://pubmed.ncbi.nlm.nih.gov', 'https://pmc.ncbi.nlm.nih.gov'];
  const pm = (n: number) => ({ url: `https://pubmed.ncbi.nlm.nih.gov/${n}/`, citation: `A (2024) 'S${n}'. Available at: https://pubmed.ncbi.nlm.nih.gov/${n}/` });
  const refs = [pm(1), pm(2), pm(3), { url: 'https://www.nhs.uk/x', citation: 'NHS (2024) X. Available at: https://www.nhs.uk/x' }];
  const alternates = new Map([
    ['https://pubmed.ncbi.nlm.nih.gov/1/', ['https://pmc.ncbi.nlm.nih.gov/articles/PMC1/']],
    ['https://pubmed.ncbi.nlm.nih.gov/2/', ['https://www.mdpi.com/a/1']],
  ]);
  const out = spreadAcrossSites(refs, approved, alternates);
  const hosts = out.map((r) => new URL(r.url).hostname);
  assert.deepEqual(new Set(hosts), new Set(['www.nhs.uk', 'www.mdpi.com', 'pubmed.ncbi.nlm.nih.gov', 'pmc.ncbi.nlm.nih.gov']));
  const moved = out.find((r) => r.url === 'https://www.mdpi.com/a/1')!;
  assert.match(moved.citation!, /Available at: https:\/\/www\.mdpi\.com\/a\/1$/);
});
