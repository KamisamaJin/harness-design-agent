import { existsSync } from 'node:fs';
import { chromium, devices } from 'playwright';

const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let browserPromise;

function getBrowser() {
  const executablePath = process.env.CHROME_PATH || (existsSync(macChrome) ? macChrome : undefined);
  browserPromise ||= chromium.launch({ headless: true, executablePath })
    .then((browser) => {
      browser.on('disconnected', () => { browserPromise = undefined; });
      return browser;
    })
    .catch((error) => {
      browserPromise = undefined;
      throw new Error(`无法启动测试浏览器。请运行 npx playwright install chromium，或设置 CHROME_PATH。 ${error.message.split('\n')[0]}`);
    });
  return browserPromise;
}

export async function closeBrowser() {
  await (await browserPromise?.catch(() => null))?.close();
}

function locate(page, step) {
  if (step.selector) return page.locator(step.selector);
  const options = { exact: step.exact ?? true };
  return step.role
    ? page.getByRole(step.role, { ...options, name: step.text })
    : page.getByText(step.text, options);
}

export async function playtest(url, steps, width, signal) {
  const browser = await getBrowser();
  const context = await browser.newContext({
    ...devices['iPhone 13'],
    viewport: { width, height: 844 },
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  const abort = () => { context.close().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    await context.route('**/*', (route) => route.request().url() === url ? route.continue() : route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(2600);
    const errors = [];
    const trace = [];
    page.on('pageerror', (error) => errors.push(error.message.slice(0, 350)));
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 7000 });
    let actions = 0;
    let assertionsAfterAction = 0;
    const initiallyVisible = new Map();
    for (const step of steps.filter(({ kind }) => kind === 'expect')) {
      initiallyVisible.set(step, await locate(page, step).first().isVisible().catch(() => false));
    }

    for (const step of steps) {
      signal.throwIfAborted();
      try {
        if (step.kind === 'wait') {
          await page.waitForTimeout(step.ms);
        } else if (step.kind === 'scroll') {
          await page.evaluate((offset) => window.scrollBy(0, offset), step.y);
        } else {
          const target = locate(page, step);
          if (step.kind === 'expect') {
            await target.waitFor({ state: 'visible' });
            if (actions && !initiallyVisible.get(step)) assertionsAfterAction++;
          } else {
            if (step.kind === 'tap') await target.tap();
            if (step.kind === 'fill') await target.fill(step.value);
            if (step.kind === 'select') await target.selectOption(step.value);
            if (step.kind === 'press') await target.press(step.value);
            actions++;
          }
        }
        trace.push({ ...step, passed: true });
      } catch (error) {
        trace.push({ ...step, passed: false, error: error.message.split('\n').slice(0, 4).join(' ').slice(0, 450) });
        break;
      }
    }

    const layout = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
    }));
    const text = (await page.locator('body').innerText()).trim().slice(0, 3400);
    const screenshot = await page.screenshot({ animations: 'disabled', timeout: 5000 });
    const passed = Boolean(text) && !errors.length && layout.content <= width + 2 && trace.every((step) => step.passed);
    return { trace, errors, layout, text, screenshot, passed, verified: passed && assertionsAfterAction > 0 };
  } finally {
    signal.removeEventListener('abort', abort);
    await context.close();
  }
}
