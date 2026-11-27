import { maxHtml, readString } from './design-tools.mjs';

export const prototypeHeaders = {
  'Content-Security-Policy': [
    'sandbox allow-scripts', "default-src 'none'", "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'", 'img-src data:', 'font-src data:',
    "base-uri 'none'", "form-action 'none'",
  ].join('; '),
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

export function readDraft(input) {
  const html = readString(input.html, 'html', maxHtml);
  if (!/^<!doctype html>/i.test(html) || !/<meta[^>]+name=["']viewport["']/i.test(html)) {
    throw new Error('HTML needs <!doctype html> and a viewport meta tag.');
  }
  return {
    html,
    metadata: {
      title: readString(input.title, 'title', 120),
      idea: readString(input.idea, 'idea', 1000),
      change: readString(input.change, 'change', 1000),
      assumptions: Array.isArray(input.assumptions)
        ? input.assumptions.slice(0, 8).map((a) => readString(a, 'assumption', 320)) : [],
    },
  };
}

export function applyEdits(source, edits) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 12) {
    throw new Error('Provide 1 to 12 exact source edits.');
  }
  let html = source;
  for (const { find, replace } of edits) {
    if (typeof find !== 'string' || !find.length || typeof replace !== 'string' || replace.length > maxHtml) {
      throw new Error('Each edit needs a nonempty find string and a replacement string.');
    }
    const start = html.indexOf(find);
    if (start < 0 || html.indexOf(find, start + find.length) >= 0) {
      throw new Error(`Use a source snippet that occurs once. Could not locate uniquely: ${find.slice(0, 100)}`);
    }
    html = html.slice(0, start) + replace + html.slice(start + find.length);
  }
  return html;
}
