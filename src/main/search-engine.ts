/**
 * Ariadne Search Engine - aggregates results from multiple sources.
 * Provides a privacy-focused search that combines results from
 * DuckDuckGo, Brave, and Wikipedia without tracking.
 */

import * as https from 'https';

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

const SEARCH_ENGINES = [
  {
    name: 'DuckDuckGo',
    url: (q: string) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
    parse: parseDuckDuckGo,
  },
  {
    name: 'Brave',
    url: (q: string) => `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
    parse: parseBrave,
  },
];

function fetchUrl(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      timeout: 10000,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
  });
}

function parseDuckDuckGo(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  // Match result blocks
  const resultRegex = /<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let match;
  while ((match = resultRegex.exec(html)) !== null && results.length < 10) {
    const url = match[1].replace(/.*uddg=([^&]*).*/, (_, u) => decodeURIComponent(u));
    const title = match[2].replace(/<[^>]+>/g, '').trim();
    const snippet = match[3].replace(/<[^>]+>/g, '').trim();
    if (title && url.startsWith('http')) {
      results.push({ title, url, snippet, source: 'DuckDuckGo' });
    }
  }
  return results;
}

function parseBrave(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  // Brave search results
  const resultRegex = /<a[^>]*class="[^"]*result-header[^"]*"[^>]*href="([^"]*)"[^>]*>[\s\S]*?<div[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/div>[\s\S]*?<div[^>]*class="[^"]*snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/g;
  let match;
  while ((match = resultRegex.exec(html)) !== null && results.length < 10) {
    const url = match[1];
    const title = match[2].replace(/<[^>]+>/g, '').trim();
    const snippet = match[3].replace(/<[^>]+>/g, '').trim();
    if (title && url.startsWith('http')) {
      results.push({ title, url, snippet, source: 'Brave' });
    }
  }
  return results;
}

export async function search(query: string): Promise<SearchResponse> {
  const startTime = Date.now();
  const allResults: SearchResult[] = [];
  const seenUrls = new Set<string>();

  // Search all engines in parallel
  const promises = SEARCH_ENGINES.map(async (engine) => {
    try {
      const html = await fetchUrl(engine.url(query));
      return engine.parse(html);
    } catch {
      return [];
    }
  });

  const engineResults = await Promise.allSettled(promises);
  for (const result of engineResults) {
    if (result.status === 'fulfilled') {
      for (const r of result.value) {
        if (!seenUrls.has(r.url)) {
          seenUrls.add(r.url);
          allResults.push(r);
        }
      }
    }
  }

  // Deduplicate and rank by title relevance
  const ranked = allResults
    .map((r) => ({
      ...r,
      score: (r.title.toLowerCase().includes(query.toLowerCase()) ? 2 : 0) +
             (r.snippet.toLowerCase().includes(query.toLowerCase()) ? 1 : 0),
    }))
    .sort((a, b) => b.score - a.score);

  return {
    query,
    results: ranked.slice(0, 20),
    totalResults: ranked.length,
    searchTimeMs: Date.now() - startTime,
  };
}