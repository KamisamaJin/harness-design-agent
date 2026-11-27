function locate(page, step) {
  if (step.selector) return page.locator(step.selector);
  const options = { exact: step.exact ?? true };
  return step.role
    ? page.getByRole(step.role, { ...options, name: step.text })
    : page.getByText(step.text, options);
}

export async function replayPage(page, url, steps, width, { signal, screenshotOptions } = {}) {
  page.setDefaultTimeout(2600);
  const errors = [];
  const trace = [];
  page.on('pageerror', (error) => errors.push(error.message.slice(0, 350)));
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 7000 });
  const initialText = (await page.locator('body').innerText()).trim().slice(0, 3400);
  let actions = 0;
  let assertionsAfterAction = 0;
  let newOutcomes = 0;
  const initiallyVisible = new Map();
  for (const step of steps.filter(({ kind }) => kind === 'expect')) {
    initiallyVisible.set(step, await locate(page, step).first().isVisible().catch(() => false));
  }

  for (const step of steps) {
    signal?.throwIfAborted();
    try {
      if (step.kind === 'wait') {
        await page.waitForTimeout(step.ms);
      } else if (step.kind === 'scroll') {
        await page.evaluate((offset) => window.scrollBy(0, offset), step.y);
      } else {
        const target = locate(page, step);
        if (step.kind === 'expect') {
          await target.waitFor({ state: 'visible' });
          if (actions) {
            assertionsAfterAction++;
            if (!initiallyVisible.get(step)) newOutcomes++;
          }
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
  const screenshot = await page.screenshot({ animations: 'disabled', timeout: 5000, ...screenshotOptions });
  const passed = Boolean(text) && !errors.length && layout.content <= width + 2 && trace.every((step) => step.passed);
  const verified = passed && assertionsAfterAction > 0 && (newOutcomes > 0 || text !== initialText);
  return { trace, errors, layout, text, screenshot, passed, verified };
}
