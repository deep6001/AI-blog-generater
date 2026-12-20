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
