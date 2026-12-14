// Chromium runs the real page. Only the host database and clipboard are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.route('**/*', route => route.abort());
    const marker = '#APPEND-NEW-ENTRIES-ABOVE';
    const date = new Date().toISOString().slice(0, 10);
    const lines = ['api', 'web'].map(repo => JSON.stringify({ repo, date, title: repo + ' work', ticket:'#12', type:'review' }));
    await page.evaluate(() => {
      window.copies = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => window.copies.push(text) } });
      window.claude = { use: async name => name === 'db' ? {
        doc: () => ({ onSnapshot(next, error) {
          window.update = aliases => next({ exists: true, metadata:{fromCache:false}, data:() => ({aliases}) });
          window.revoke = () => error({code:'revoked'});
        } })
      } : null };
    });
    const html = fs.readFileSync(path.join(__dirname, '../templates/work-log.html'), 'utf8');
    await page.setContent(html.replace(marker, [...lines,marker].join('\n')));
    const project = page.locator('#f-project');
    const copy = page.locator('#copy');
    await project.selectOption('api');
    await page.evaluate(() => window.update({api:'Service'}));
    assert.equal(await project.inputValue(), 'Service');
    await copy.click();
    const [text] = await page.evaluate(() => window.copies);
    assert.match(text, /api work/);
    assert.doesNotMatch(text, /web work/);
    await page.evaluate(() => window.update({api:'Service', web:'Service'}));
    assert.equal(await copy.isDisabled(), true);
    assert.ok(await page.locator('#scope-note').isVisible());
    await page.evaluate(() => window.revoke());
    assert.equal(await copy.isDisabled(), true);
    assert.doesNotMatch(await project.innerText(), /Service/);
    await project.selectOption('web');
    await copy.click();
    const copies = await page.evaluate(() => window.copies);
    assert.equal(copies.length, 2);
    assert.match(copies[1], /web work/);
    assert.doesNotMatch(copies[1], /api work/);
    assert.deepEqual(errors, []);
    console.log('Chromium project scope, delayed aliases, clipboard and revocation passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
