import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  decodeHtmlEntities,
  isChallengePage,
  isSearchEngineHost,
  parseSearchResultsFromHtml,
  rankSearchResults,
  unwrapSearchResultUrl,
} from '../src/main/ai/search-results';

test('decodes HTML entities in titles, snippets and hrefs', () => {
  assert.equal(decodeHtmlEntities('Cats &amp; dogs &#8212; &#x201C;best&#x201D;'), 'Cats & dogs — “best”');
  assert.equal(decodeHtmlEntities('Fish &amp; chips'), 'Fish & chips');
});

test('unwraps DuckDuckGo HTML redirect links', () => {
  const href =
    '//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fclimate%3Fid%3D7%26ref%3Dddg&amp;rut=abc123';
  assert.equal(
    unwrapSearchResultUrl(href, 'https://html.duckduckgo.com/html/?q=climate+report'),
    'https://example.com/climate?id=7&ref=ddg'
  );
  assert.equal(
    unwrapSearchResultUrl(
      'https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.nature.com%2Farticles%2Fd41586',
      'https://duckduckgo.com/?q=test'
    ),
    'https://www.nature.com/articles/d41586'
  );
});

test('unwraps Google /url and Yahoo RU redirect links', () => {
  assert.equal(
    unwrapSearchResultUrl(
      '/url?q=https://www.bbc.com/news/science-environment-123&sa=U&ved=2ahUKEwi',
      'https://www.google.com/search?q=climate'
    ),
    'https://www.bbc.com/news/science-environment-123'
  );
  assert.equal(
    unwrapSearchResultUrl(
      'https://www.google.co.uk/url?url=https%3A%2F%2Fexample.org%2Freport',
      'https://www.google.co.uk/search?q=report'
    ),
    'https://example.org/report'
  );
  assert.equal(
    unwrapSearchResultUrl(
      'https://r.search.yahoo.com/_ylt=Awr/RV=2/RE=1750000000/RO=10/RU=https%3a%2f%2fnews.example.net%2fstory%3Fa%3d1/RK=2/RS=abc-',
      'https://search.yahoo.com/search?p=story'
    ),
    'https://news.example.net/story?a=1'
  );
});

test('unwraps Bing ck/a base64url redirect links', () => {
  const target = 'https://www.nature.com/articles/d41586-026-00001-1?utm_source=bing&x=1'
  const encoded = Buffer.from(target, 'utf8').toString('base64url')
  const href = `https://www.bing.com/ck/a?!&&p=abc123&u=a1${encoded}&ntb=1`
  assert.equal(unwrapSearchResultUrl(href, 'https://www.bing.com/search?q=study'), target)
});

test('rejects non-http links and search engine hosts are recognised', () => {
  assert.equal(unwrapSearchResultUrl('javascript:void(0)'), null);
  assert.equal(unwrapSearchResultUrl('mailto:someone@example.com'), null);
  assert.equal(unwrapSearchResultUrl('https://www.bing.com/search?q=test'), 'https://www.bing.com/search?q=test');
  assert.equal(isSearchEngineHost('www.bing.com'), true);
  assert.equal(isSearchEngineHost('html.duckduckgo.com'), true);
  assert.equal(isSearchEngineHost('www.google.co.uk'), true);
  assert.equal(isSearchEngineHost('notbing.com'), false);
  assert.equal(isSearchEngineHost('example.com'), false);
});

test('rankSearchResults unwraps DDG links, skips engine/self links and deduplicates', () => {
  const candidates = [
    {
      title: 'Climate report 2026 &amp; findings',
      url: '//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.org%2Fclimate-report%3Futm_source%3Dddg&amp;rut=1',
      snippet: 'Climate report 2026 &amp; findings: detailed analysis of emissions and policy.',
    },
    {
      title: 'Duplicate climate report',
      url: 'https://www.example.org/climate-report?utm_medium=social',
      snippet: 'Same page from another engine.',
    },
    {
      title: 'DuckDuckGo settings',
      url: '//duckduckgo.com/l/?uddg=https%3A%2F%2Fduckduckgo.com%2Fsettings',
      snippet: 'Search settings',
    },
    {
      title: 'Current page result',
      url: 'https://html.duckduckgo.com/html/something',
      snippet: 'Should be skipped as a search host',
    },
    {
      title: 'Completely unrelated page',
      url: 'https://unrelated.example/page',
      snippet: 'Nothing matching here',
    },
  ];

  const results = rankSearchResults(candidates, 'climate report 2026', {
    pageUrl: 'https://html.duckduckgo.com/html/?q=climate+report+2026',
  });

  assert.deepEqual(
    results.map((result) => result.url),
    ['https://www.example.org/climate-report?utm_source=ddg', 'https://unrelated.example/page']
  );
  assert.equal(results[0].title, 'Climate report 2026 & findings');
  assert.ok(results[0].score > results[1].score);
  // A valid result with zero literal term matches must still be returned.
  assert.equal(results[1].title, 'Completely unrelated page');
});

test('rankSearchResults honours wiki exclusion but keeps results when nothing matches', () => {
  const candidates = [
    { title: 'Climate change - Wikipedia', url: 'https://en.wikipedia.org/wiki/Climate_change', snippet: 'Encyclopedia entry' },
    { title: 'Climate policy explainer', url: 'https://www.example.com/climate-policy', snippet: 'A plain-language explainer.' },
    { title: 'Something else entirely', url: 'https://www.example.com/other', snippet: 'Other notes.' },
  ];

  const results = rankSearchResults(candidates, 'climate policy exclude wikipedia', {
    pageUrl: 'https://www.google.com/search?q=climate+policy',
    excludeWiki: true,
  });

  assert.deepEqual(
    results.map((result) => result.url),
    ['https://www.example.com/climate-policy', 'https://www.example.com/other']
  );
});

test('parseSearchResultsFromHtml reads DuckDuckGo HTML result blocks', () => {
  const encoded = encodeURIComponent('https://www.example.com/climate-2026?a=1&b=2');
  const html = `
    <html><body>
      <div class="result results_links">
        <h2 class="result__title">
          <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encoded}&amp;rut=abc">Climate report <b>2026</b> &amp; data</a>
        </h2>
        <a class="result__snippet" href="//duckduckgo.com/l/?uddg=${encoded}&amp;rut=abc">A new &amp; detailed <b>climate</b> report for 2026.</a>
      </div>
      <div class="result results_links">
        <h2 class="result__title">
          <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.other.org%2Fpolicy&amp;rut=def">Policy analysis</a>
        </h2>
        <div class="result__snippet">Independent analysis of climate policy options.</div>
      </div>
    </body></html>`;

  const results = parseSearchResultsFromHtml(html, 'https://html.duckduckgo.com/html/?q=climate+report+2026', 'climate report 2026');
  assert.equal(results.length, 2);
  assert.equal(results[0].url, 'https://www.example.com/climate-2026?a=1&b=2');
  assert.equal(results[0].title, 'Climate report 2026 & data');
  assert.match(results[0].snippet || '', /climate report for 2026/i);
  assert.equal(results[1].url, 'https://www.other.org/policy');
  assert.match(results[1].snippet || '', /climate policy options/i);
});

test('parseSearchResultsFromHtml prefers Bing h2 titles over site attribution and ignores footer links', () => {
  const target = 'https://www.example.org/climate-report'
  const encoded = Buffer.from(target, 'utf8').toString('base64url')
  const href = `https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=a1${encoded}&amp;ntb=1`
  const html = `
    <html><body>
      <ol id="b_results">
        <li class="b_algo" data-id iid=SERP.5001>
          <div class="b_tpcn">
            <a class="tilk" aria-label="example.org" href="${href}">
              example.org https://www.example.org
            </a>
          </div>
          <h2><a target="_blank" href="${href}"><strong>Climate report 2026</strong></a></h2>
          <div class="b_caption"><p class="b_lineclamp2">A detailed independent climate report for 2026.</p></div>
        </li>
        <li class="b_algo" data-id iid=SERP.5002>
          <h2><a href="${href}">Second climate analysis</a></h2>
          <div class="b_caption"><p>More climate analysis and data.</p></div>
        </li>
      </ol>
      <footer>
        <a href="http://go.microsoft.com/fwlink/?LinkId=521839">Privacy</a>
        <a href="http://go.microsoft.com/fwlink/?LinkID=246338">Terms</a>
      </footer>
    </body></html>`;

  const results = parseSearchResultsFromHtml(html, 'https://www.bing.com/search?q=climate+report', 'climate report 2026');
  assert.equal(results.length, 1, 'duplicate destination is deduplicated');
  assert.equal(results[0].title, 'Climate report 2026');
  assert.equal(results[0].url, target);
  assert.match(results[0].snippet || '', /detailed independent climate report/i);
  assert.ok(!results.some((result) => /Privacy|Terms|example\.org https/i.test(result.title)));
});

test('parseSearchResultsFromHtml reads Bing algo blocks and redirects', () => {
  const target = 'https://www.nature.com/articles/d41586-026-00001-1';
  const encoded = Buffer.from(target, 'utf8').toString('base64url');
  const html = `
    <html><body>
      <ol id="b_results">
        <li class="b_algo">
          <h2><a href="https://www.bing.com/ck/a?!&&amp;p=abc&amp;u=a1${encoded}&amp;ntb=1">Major climate study</a></h2>
          <div class="b_caption"><p>Researchers published a major climate study in 2026.</p></div>
        </li>
      </ol>
    </body></html>`;

  const results = parseSearchResultsFromHtml(html, 'https://www.bing.com/search?q=climate+study', 'climate study');
  assert.equal(results.length, 1);
  assert.equal(results[0].url, target);
  assert.equal(results[0].title, 'Major climate study');
  assert.match(results[0].snippet || '', /major climate study/i);
});

test('isChallengePage ignores script/style mentions and normal SERPs, catches real challenges', () => {
  const normalSerp = `
    <html>
      <head>
        <script>window.captchaConfig = { recaptcha: false, blocked: false, accessDenied: "none" };</script>
        <style>.captcha-badge { display: none; }</style>
      </head>
      <body>
        <ol id="b_results">
          <li class="b_algo">
            <h2><a href="https://example.com/article">How blocked domains work with DNS</a></h2>
            <div class="b_caption"><p>Detailed guide covering ISP access denied pages and rate limited APIs. ${'word '.repeat(400)}</p></div>
          </li>
        </ol>
      </body>
    </html>`;
  assert.equal(isChallengePage(normalSerp), false);

  const ddgChallenge = `<html><body><p>Unfortunately, bots use DuckDuckGo too. Please complete the following challenge to confirm this search was made by a human.</p></body></html>`;
  assert.equal(isChallengePage(ddgChallenge), true);

  const cfChallenge = `<html><head><title>Just a moment...</title></head><body>Checking your browser before accessing example.com.</body></html>`;
  assert.equal(isChallengePage(cfChallenge), true);

  const shortBlocked = `<html><body><h1>Access denied</h1><p>You have been blocked by our firewall.</p></body></html>`;
  assert.equal(isChallengePage(shortBlocked), true);

  const googleTraffic = `<html><body>Our systems have detected unusual traffic from your computer network.</body></html>`;
  assert.equal(isChallengePage(googleTraffic), true);
});
