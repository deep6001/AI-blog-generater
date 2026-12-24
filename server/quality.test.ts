import test from 'node:test';
import assert from 'node:assert/strict';
import { exactTitle, withExactTitle, qualityIssues, repeatedSentences } from './quality';

test('the title is the first line typed, without a list number or label', () => {
  assert.equal(exactTitle('349. Why Is a Steroid Like Prednisolone Taken With Abiraterone?\nDescription:\nAbiraterone is...'), 'Why Is a Steroid Like Prednisolone Taken With Abiraterone?');
  assert.equal(exactTitle('Title: Pros and Cons of Neurofeedback for Children with ADHD: What Parents Should Know\n'), 'Pros and Cons of Neurofeedback for Children with ADHD: What Parents Should Know');
  assert.equal(exactTitle('  Can Eyelid Surgery (Blepharoplasty) Make Meibomian Gland Dysfunction Worse?  '), 'Can Eyelid Surgery (Blepharoplasty) Make Meibomian Gland Dysfunction Worse?');
  assert.equal(exactTitle(''), '');
});

test('the H1 is replaced with the exact title, or added when missing', () => {
  assert.equal(withExactTitle('# Could Neurofeedback Help?\n\nIntro.', 'Pros and Cons of Neurofeedback'), '# Pros and Cons of Neurofeedback\n\nIntro.');
  assert.equal(withExactTitle('Intro.', 'T'), '# T\n\nIntro.');
  assert.equal(withExactTitle('# Keep\n', ''), '# Keep\n');
});

const article = (extra = '') => `# T

Neurofeedback trains brain activity using a screen and sensors on the scalp.

## How Long Does It Take?

There is no agreed course length for every child. Most programmes offer 20 to 40 sessions over 10 to 20 weeks.

## Frequently Asked Questions

**1. How many sessions are needed?**
There is no agreed course length for every child.
${extra}
## References

1. NHS (2024) X. Available at: https://www.nhs.uk/x
`;

test('a sentence repeated in another section is reported', () => {
  assert.equal(repeatedSentences(article()).length, 1);
  assert.match(qualityIssues(article()).join('\n'), /Remove repetition: .*no agreed course length.*How Long Does It Take\?.*Frequently Asked Questions/);
});

test('too many "ask your team" lines and caveats are reported, a few are fine', () => {
  const ask = (n: number) => Array.from({ length: n }, (_, i) => `Ask your pharmacist about point ${i} today.`).join(' ');
  assert.equal(qualityIssues(article(ask(6))).some((i) => /ask your team/.test(i)), false);
  assert.match(qualityIssues(article(ask(7))).join('\n'), /Too many generic "ask your team[^]*\(7; at most 6\)/);
  const caveat = Array.from({ length: 4 }, (_, i) => `Study ${i} cannot predict your own result.`).join(' ');
  assert.match(qualityIssues(article(caveat)).join('\n'), /Too many caveats[^]*\(4; at most 3\)/);
});

test('long sentences are reported for splitting', () => {
  const long = Array.from({ length: 6 }, (_, i) => `Sentence ${i} ${'goes on and on with many more words '.repeat(4)}until it ends.`).join(' ');
  assert.match(qualityIssues(article(long)).join('\n'), /Make it easier to read: .*6 sentences are over 25 words/);
});
