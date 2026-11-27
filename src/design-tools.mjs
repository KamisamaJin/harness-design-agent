export const instructions = `
You are the mobile UX designer and prototype implementer in this workbench. The user's whole brief is the input. Do not ask follow-up questions. Work in the user's language where possible. Interpret the brief as the design goal, and simulate unknown facts. Use only the supplied workbench tools and a final recap.

Find one concrete moment when someone would use the phone, and one reason they might get stuck. A conventional implementation is a useful comparison. Look for a change in who does an action, when it happens, what information the person can act on, or what choices the phone can offer. Borrow useful interaction mechanisms across domains when they fit. Make the design idea visible in an actual decision or outcome in the prototype. The order, number of drafts, scope of exploration, and visual style are up to you.

Create a self-contained HTML document using inline CSS and JavaScript. No external resources, network dependencies, or real actions. Use semantic HTML, readable type, distinct visual hierarchy, accessible controls, responsive flow, visible feedback, thumb-friendly targets, and a mobile viewport meta tag. Keep the implementation compact and focus on the interactions that demonstrate the idea. For consequential simulation assumptions, consider a small accessible scenario switcher or use the startup query parameter "scenario" in the HTML. Provide representative data, state changes, and a way to retry or recover when relevant.

Actually play the prototype using play_prototype. Treat screenshots, layout and action traces as evidence. Improve the design in response to something concrete that you observe, then replay affected interactions on the revision. Use revise_prototype for local source edits. Use an actual touch action followed by an assertion of the visible outcome, and exercise an important exception when the brief has one. A good main path can coexist with a failed idea or an earlier draft. The workbench will publish only a particular revision with a passing interactive playtest. Once you have a convincing tested revision, call publish_preview, then give a brief recap. Keep intermediate prose short.
`.trim();

const string = { type: 'string' };
const integer = { type: 'integer' };
function object(properties, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false };
}
function tool(name, description, inputSchema) {
  return { type: 'function', name, description, inputSchema };
}
const steps = {
  type: 'array',
  maxItems: 12,
  items: object({
    kind: { enum: ['tap', 'fill', 'select', 'press', 'expect', 'scroll', 'wait'] },
    text: string, role: string, selector: string, exact: { type: 'boolean' },
    value: string, y: integer, ms: integer,
  }, ['kind']),
};
export const tools = [
  tool('save_prototype',
    'Save an isolated revision of a complete standalone mobile HTML document, with its interaction idea, consequential assumptions and what changed. Serves it to play_prototype immediately.',
    object({ title: string, idea: string, change: string, assumptions: { type: 'array', items: string }, html: string })),
  tool('revise_prototype',
    'Save a new revision based on exact unique source replacements, without resending the whole HTML. Each find string must occur exactly once at the time it is applied. The original stays available.',
    object({ revision: integer, change: string, edits: { type: 'array', maxItems: 12, items: object({ find: string, replace: string }) } })),
  tool('play_prototype',
    'Open a fresh touch browser on a saved revision and return a real mobile screenshot, visible text, layout and step trace. An empty steps array inspects the initial view. Use kind tap/fill/select/press/expect with an exact text and optional accessible role, or a CSS selector. Use value for fill/select/press, y for scroll and ms (up to 1800) for wait. An optional scenario is passed to the HTML as a startup query parameter. For publication, play a meaningful touch path with a visible outcome assertion after the action.',
    object({ revision: integer, name: string, scenario: string, width: integer, steps }, ['revision', 'name', 'steps'])),
  tool('publish_preview',
    'Publish a specific revision that has a passing interactive playtest, and return a shareable phone URL. Use once, when ready to hand off.',
    object({ revision: integer, summary: string })),
];

export const reportId = /^[0-9a-f-]{36}$/;
export const maxHtml = 180_000;

export function readString(value, name, max, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw new Error(`${name} must be a string with at most ${max} characters.`);
  }
  return value.trim();
}

export function readSteps(input) {
  if (!Array.isArray(input) || input.length > 12) throw new Error('Provide up to 12 playtest steps.');
  return input.map((step) => {
    if (step.kind === 'wait' && Number.isInteger(step.ms) && step.ms >= 0 && step.ms <= 1800) {
      return { kind: 'wait', ms: step.ms };
    }
    if (step.kind === 'scroll' && Number.isInteger(step.y) && Math.abs(step.y) <= 2400) {
      return { kind: 'scroll', y: step.y };
    }
    if (!['tap', 'fill', 'select', 'press', 'expect'].includes(step.kind)) {
      throw new Error('Invalid playtest action or wait / scroll values.');
    }
    const selector = readString(step.selector, 'selector', 280, true);
    const target = selector ? { selector } : {
      text: readString(step.text, 'text', 240),
      role: readString(step.role, 'role', 40, true),
      exact: step.exact !== false,
    };
    const value = ['fill', 'select', 'press'].includes(step.kind) ? {
      value: readString(step.value, 'value', 1000, true),
    } : {};
    return { kind: step.kind, ...target, ...value };
  });
}
