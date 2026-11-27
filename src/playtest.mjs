import { existsSync } from 'node:fs';
import { chromium, devices } from 'playwright';
import { replayPage } from './browser-replay.mjs';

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
    return await replayPage(page, url, steps, width, { signal });
  } finally {
    signal.removeEventListener('abort', abort);
    await context.close();
  }
}
