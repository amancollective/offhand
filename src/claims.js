// Flags lines an AI presenter shouldn't say. Runs on the server and in the browser.
//
// An AI presenter is nobody: it hasn't used the product, and it can't promise
// results. A script that says otherwise is a made-up testimonial, which
// advertising rules in many places forbid (in the US, the FTC's rule on fake
// reviews and testimonials covers AI-generated ones). These checks catch the
// common phrasings; they can't catch everything, so read what you make.

const RULES = [
  { kind: 'experience', why: 'An AI presenter hasn\'t used the product, so this reads as a made-up customer\'s experience.',
    re: /\b(i|i've|i'd|i'm|we've)\s+(have\s+|had\s+|been\s+|finally\s+|just\s+|actually\s+)?(been\s+)?(using|used|tried|trying|bought|ordered|switched|swapped|tested|love[ds]?|noticed|started)\b/i },
  { kind: 'experience', why: 'This describes the presenter\'s own body, home or results, which an AI presenter doesn\'t have.',
    re: /\bmy\s+(skin|hair|face|body|acne|wrinkles|back|knees|sleep|energy|dog|cat|kids?|baby|husband|wife|partner|mum|mom|weight|routine|results?|life|bank account|business|sales)\b/i },
  { kind: 'experience', why: 'This sounds like a personal review, which an AI presenter can\'t give.',
    re: /\b(honest review|my review|i didn'?t believe|changed my life|game[- ]changer for me|(?:days?|weeks?|months?) later|week (two|2|three|3)|after (one|two|three|\d+) (days?|weeks?|months?)|holy grail|ride or die|obsessed)\b/i },
  { kind: 'result', why: 'A promised or guaranteed result needs proof, and some (health, money, weight) are tightly regulated.',
    re: /\b(guarantee[ds]?|cures?|cured|heals?|100\s?%|instantly|overnight results|risk[- ]free|lose \d+\s?(lbs?|pounds|kg|kilos)|get rich|passive income|no side effects)\b/i },
  { kind: 'proof', why: 'Claims like this need evidence you can show if asked.',
    re: /\b(clinically (proven|tested)|doctor[- ](recommended|approved)|dermatologist[- ](recommended|approved)|fda[- ]approved|scientifically proven|#1|number one|best[- ]selling|award[- ]winning)\b/i },
  { kind: 'person', why: 'Presenters must not look like, or claim to be, a real person.',
    re: /\b(looks? like|lookalike|look-alike|celebrity|famous|influencer named|impersonat\w*|deepfake|in the style of [A-Z])/i },
];

/** Returns a list of {kind, why, match} for anything in the text worth a second look. */
export function checkClaims(text) {
  const found = [];
  const s = String(text ?? '');
  for (const r of RULES) {
    const m = r.re.exec(s);
    if (m) found.push({ kind: r.kind, why: r.why, match: m[0] });
  }
  return found;
}

/** Checks every line of a script; returns [{line, index, problems}] for lines with problems. */
export function checkScript(lines) {
  return lines.map((line, index) => ({ line, index, problems: checkClaims(line) })).filter((x) => x.problems.length);
}

export const KINDS = { experience: 'Made-up experience', result: 'Promised result', proof: 'Needs proof', person: 'Real person' };
