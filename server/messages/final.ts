// Tells from its words whether a step cannot be undone. `msg ask` and the page both ask here.
// When the words are not clear it says yes, which only adds one question.

const CANNOT = String.raw`(?:cannot|can['’]?t|(?:can|could) not|couldn['’]t|can (?:never|no longer)|(?:not|n['’]t|never) (?:be )?(?:able|possible) to|unable to|impossible to|no (?:\w+ )?way to)`;
const BACK = String.raw`(?:undo|undone|undoing|reverse|reversed|revert|reverted|restored?|recover|recovered|recall|recalled|unsend|unsent|retrieved?|(?:go|roll|rolled|turn|turned|take|taken|change|changed|put|bring|brought|get)(?: (?:it|this|that|them))? back)`;
const LOST = "(?:deleted?|removed?|lost|gone|erased?|destroyed?|wiped?|dropped|purged?)";
const FINAL = new RegExp(String.raw`\b(?:${CANNOT} (?:(?!(?:and|or|but|so)\b)\w+ ){0,3}?${BACK}|irreversibl[ey]|(?:not|non|n['’]t)[ -](?:\w+ )?reversible|(?:is|are) permanent|${LOST} (?:forever|permanently|for good(?! \w))|permanently ${LOST}|no (?:way back|going back|turning back|undo(?! (?:is|was)? ?(?:needed|required|necessary))))\b`, "gi");
// It can be undone until then.
const LATER = /^(?: \w+){0,2} after (?:\w+ )?(?:minute|hour|day|week|month|year)s?\b/i;
// The words right before turn it around, such as "nothing that cannot be undone".
const THAT = String.raw`(?: (?:here|in (?:it|this)|of (?:it|this|these)))?`;
const NOT = new RegExp(String.raw`(?:\b(?:nothing|none|(?:not|n['’]t|never|without)\b[^.;:!?]*\banything)${THAT}(?: that| which)?(?: (?:you|we|i|is|are))?|\bno (?!(?:this|that|it|they|these)\b)\w+${THAT}(?: (?:that|which)(?: (?:you|we|i|is|are))?| is| are)|(?:\bnot|n['’]t|\bnever)) $`, "i");
// "If we cannot revert, restore the backup" tells what to do then.
const IF = /\b(?:if|in case) (?:(?:the|this|that) )?\w+ $/i;

export function isFinal(undo: string): boolean {
  const text = undo.replace(/\s+/g, " ");
  return [...text.matchAll(FINAL)].some((m) => !NOT.test(text.slice(0, m.index)) && !IF.test(text.slice(0, m.index)) && !LATER.test(text.slice(m.index + m[0].length)));
}
