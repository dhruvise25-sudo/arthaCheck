export interface ScrubResult {
  text: string;
  scrubbed: boolean;
  redactions: string[];
}

const PATTERNS = [
  { name: "Email", regex: /[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, mask: "[redacted]" },
  { name: "Address", regex: /\b(?:(?:residential|home|postal|permanent|correspondence)\s+)?address\s*[:=-][^\r\n]+/gi, mask: "[redacted]" },
  { name: "Identifier", regex: /\b(?:customer|proposal|application|client)[ \t]*(?:id|number|no\.?|#|code)[ \t]*[:=#-]?[ \t]*[\w\/-]+/gi, mask: "[redacted]" },

  {
    name: "PAN",
    regex: /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g,
    mask: "PAN-XXXXX",
  },
  {
    name: "Aadhaar",
    // Matches 12 digits optionally grouped with spaces/hyphens.
    regex: /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g,
    mask: "AADHAAR-XXXX",
  },
  {
    name: "Phone",
    // Indian mobile: optional +91/0, 10 digits with optional 5+5 grouping.
    regex: /(?:\+91[-\s]?)?(?:\b0)?\b[6-9]\d{4}[-\s]?\d{5}\b/g,
    mask: "PHONE-XXXXXX",
  },
  {
    name: "Account",
    // Bank account numbers: 9-18 digits optionally spaced.
    regex: /\b\d{9,18}(?:[-\s]\d+)*\b/g,
    mask: "ACCT-XXXXXX",
  },
];

const NAME_HINTS =
  /(?:name\s*[:=]\s*)([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})/gi;

/**
 * Client-side PII scrubber. Runs entirely in the browser before any network call.
 * M8 will expand this with document-image redaction; for M2 it sanitises pasted text.
 */
export function scrubPii(input: string): ScrubResult {
  const redactions: string[] = [];
  let text = input;

  for (const { name, regex, mask } of PATTERNS) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    text = text.replace(regex, (match) => {
      redactions.push(name);
      return mask;
    });
  }

  // Soft name redaction: remove explicit "Name: ..." labels that often appear in KFS text.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  text = text.replace(NAME_HINTS, (_match, name) => {
    redactions.push("Name");
    return `Name: [redacted]`;
  });

  return {
    text,
    scrubbed: redactions.length > 0,
    redactions: [...new Set(redactions)],
  };
}
