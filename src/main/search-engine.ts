/**
 * Ariadne Search Engine - aggregates results from multiple sources.
 * Provides a privacy-focused search that combines results from
 * DuckDuckGo, Bing and Brave without tracking.
 */

import * as https from 'https';
import { parseSearchResultsFromHtml, isChallengePage } from './ai/search-results';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
  totalResults: number;
  searchTimeMs: number;
}

interface EngineHit extends SearchResult {
  score: number;
}

const SEARCH_ENGINES: Array<{
  name: string;
  url: (query: string) => string;
  parse: (html: string, baseUrl: string, query: string) => EngineHit[];
}> = [
  {
    name: 'Bing',
    url: (q: string) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    parse: (html, baseUrl, query) =>
      parseSearchResultsFromHtml(html, baseUrl, query, { limit: 12 }).map((result) => ({
        title: result.title,
        url: result.url,
        snippet: result.snippet || '',
        source: 'Bing',
        score: result.score,
      })),
  },
  {
    name: 'Brave',
    url: (q: string) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
    parse: (html, baseUrl, query) =>
      parseSearchResultsFromHtml(html, baseUrl, query, { limit: 12 }).map((result) => ({
        title: result.title,
        url: result.url,
        snippet: result.snippet || '',
        source: 'Brave',
        score: result.score,
      })),
  },
  {
    name: 'DuckDuckGo',
    url: (q: string) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
    parse: (html, baseUrl, query) =>
      parseSearchResultsFromHtml(html, baseUrl, query, { limit: 12 }).map((result) => ({
        title: result.title,
        url: result.url,
        snippet: result.snippet || '',
        source: 'DuckDuckGo',
        score: result.score,
      })),
  },
];

function fetchUrl(url: string, redirects = 3): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        timeout: 10000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
          res.resume();
          let next = res.headers.location;
          try {
            next = new URL(res.headers.location, url).href;
          } catch {
            reject(new Error(`Invalid redirect from ${url}`));
            return;
          }
          fetchUrl(next, redirects - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          data += chunk;
          if (data.length > 2_000_000) req.destroy(new Error('Search response too large'));
        });
        res.on('end', () => {
          if (isChallengePage(data)) {
            reject(new Error('Challenge page detected'));
          } else {
            resolve(data);
          }
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Timeout'));
    });
  });
}

export async function search(query: string): Promise<SearchResponse> {
  const startTime = Date.now();
  const allResults: EngineHit[] = [];

  const promises = SEARCH_ENGINES.map(async (engine) => {
    const url = engine.url(query);
    try {
      const html = await fetchUrl(url);
      return engine.parse(html, url, query);
    } catch {
      return [];
    }
  });

  const engineResults = await Promise.allSettled(promises);
  for (const result of engineResults) {
    if (result.status === 'fulfilled') {
      allResults.push(...result.value);
    }
  }

  allResults.sort((a, b) => b.score - a.score);

  // Deduplicate and rank by relevance. A URL may be returned by several engines.
  const seenUrls = new Set<string>();
  const ranked: EngineHit[] = [];
  for (const result of allResults) {
    if (seenUrls.has(result.url)) continue;
    seenUrls.add(result.url);
    ranked.push(result);
  }

  return {
    query,
    results: ranked.slice(0, 20).map(({ score: _score, ...result }) => result),
    totalResults: ranked.length,
    searchTimeMs: Date.now() - startTime,
  };
}
