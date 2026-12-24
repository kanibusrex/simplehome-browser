import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, compile, siteOf, wordsOf } from '../lib/engine.js';

const make = (...lines) => new Engine(JSON.parse(JSON.stringify(compile([lines.join('\n')]))));
const everywhere = (...lines) => { const d = compile([lines.join('\n')]); return new Engine(d, d.generic); };
const page = 'https://news.example/story';
const blocks = (e, url, type = 'script', from = page) => e.blocks(url, type, from, from);

test('a blocked domain covers its subdomains and nothing that merely ends the same', () => {
  const e = make('||ads.test^');
  assert.ok(blocks(e, 'https://ads.test/a.js'));
  assert.ok(blocks(e, 'https://cdn.ads.test/a.js'));
  assert.ok(!blocks(e, 'https://notads.test/a.js'));
  assert.ok(!blocks(e, 'https://ads.test/', 'mainFrame'));
});
test('types, party and domain options', () => {
  const e = make('/track/pixel.$image', '||cdn.test/lib.js$third-party', '/promo/banner^$domain=news.example|~sub.news.example');
  assert.ok(blocks(e, 'https://x.test/track/pixel.gif', 'image'));
  assert.ok(!blocks(e, 'https://x.test/track/pixel.gif', 'script'));
  assert.ok(blocks(e, 'https://cdn.test/lib.js'));
  assert.ok(!blocks(e, 'https://cdn.test/lib.js', 'script', 'https://www.cdn.test/'));
  assert.ok(blocks(e, 'https://x.test/promo/banner?1'));
  assert.ok(!blocks(e, 'https://x.test/promo/banner?1', 'script', 'https://sub.news.example/'));
  assert.ok(!blocks(e, 'https://x.test/promo/banner?1', 'script', 'https://other.example/'));
});
test('exceptions win over blocks, important wins over exceptions, a page can be let through', () => {
  const e = make('||ads.test^', '@@||ads.test/ok.js', '||ads.test/bad.js$important', '@@||ads.test/bad.js', '@@||friendly.example^$document');
  assert.ok(!blocks(e, 'https://ads.test/ok.js'));
  assert.ok(blocks(e, 'https://ads.test/bad.js'));
  assert.ok(blocks(e, 'https://ads.test/x.js'));
  assert.ok(!blocks(e, 'https://ads.test/x.js', 'script', 'https://friendly.example/a'));
});
test('only whole words file a filter', () => {
  assert.deepEqual(wordsOf('||ads.test^'), ['ads', 'test']);
  assert.deepEqual(wordsOf('/ads*'), []);
  assert.deepEqual(wordsOf('-ad-banner.'), ['ad', 'banner']);
  assert.deepEqual(wordsOf('adframe.'), []);
  const e = make('adframe.');
  assert.ok(blocks(e, 'https://x.test/myadframe.js'));
});
test('hiding is per site and can be undone', () => {
  const e = make('news.example##.ad-box', 'news.example##.promo', 'sub.news.example#@#.promo', '##.everywhere');
  assert.match(e.css(page), /\.ad-box\{/);
  assert.ok(!e.css(page).includes('everywhere'));
  assert.ok(!e.css('https://sub.news.example/').includes('.promo'));
  assert.equal(e.css('https://constructor/'), '');
});
test('hiding for every site, when asked for', () => {
  const e = everywhere('##.ad', '~news.example##.box', 'x.example#@#.ad');
  assert.equal(e.css(page), '.ad{display:none!important}');
  assert.equal(e.css('https://x.example/'), '.box{display:none!important}');
});
test('uBlock: example.* means that name under any ending', () => {
  const e = make('||pop.test^$script,domain=example.*|~shop.example.*', 'video.*##.promo', '||x.test^$domain=~safe.*');
  for (const from of ['https://example.com/', 'https://www.example.co.uk/']) assert.ok(blocks(e, 'https://pop.test/a.js', 'script', from), from);
  for (const from of ['https://shop.example.com/', 'https://example.evil.com/', 'https://notexample.com/']) assert.ok(!blocks(e, 'https://pop.test/a.js', 'script', from), from);
  assert.ok(!blocks(e, 'https://x.test/a.js', 'script', 'https://safe.org/') && blocks(e, 'https://x.test/a.js', 'script', 'https://other.org/'));
  assert.match(e.css('https://www.video.net/a'), /\.promo/);
  assert.equal(e.css('https://video.evil.net/a'), '');
});
test('uBlock: any address on one site, less the hosts let through', () => {
  const e = make('*$script,3p,denyallow=cdn.test,domain=site.test', '$image,to=~ok.test,from=pics.test', '*$script,3p');
  assert.ok(blocks(e, 'https://any.example/a.js', 'script', 'https://site.test/'));
  assert.ok(!blocks(e, 'https://a.cdn.test/a.js', 'script', 'https://site.test/'));
  assert.ok(!blocks(e, 'https://any.example/a.js', 'script', 'https://elsewhere.test/'));  // never on every site
  assert.ok(blocks(e, 'https://any.example/a.png', 'image', 'https://pics.test/') && !blocks(e, 'https://ok.test/a.png', 'image', 'https://pics.test/'));
});
test('uBlock: parts for other browsers are left out, and badfilter takes a filter back', () => {
  const e = make('!#if env_firefox', '||fox.test^', '!#if env_chromium', '||both.test^', '!#endif', '!#else', '||chrome.test^', '!#endif', '!#if !cap_html_filtering && env_chromium', '||here.test^', '!#endif', '!#if something(odd)', '||odd.test^', '!#endif',
    '||gone.test^', '||gone.test^$badfilter', '||half.test^$script,3p', '||half.test^$3p,script,badfilter', 'a.test##^script:has(x)', 'a.test##+js(noop)');
  for (const h of ['fox', 'both', 'odd', 'gone', 'half']) assert.ok(!blocks(e, `https://${h}.test/a.js`), h);
  for (const h of ['chrome', 'here']) assert.ok(blocks(e, `https://${h}.test/a.js`), h);
  assert.equal(e.css('https://a.test/'), '');
});
test('siteOf', () => {
  assert.equal(siteOf('a.b.example.com'), 'example.com');
  assert.equal(siteOf('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(siteOf('10.0.0.1'), '10.0.0.1');
});
