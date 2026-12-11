// Page content extraction script - runs in an isolated page context via
// webContents.executeJavaScript. Returns a JSON string.
//
// Privacy rules enforced here (defense in depth; the main process also
// redacts credential-shaped strings and never reads cookies or form values):
// - form controls (input/textarea/select/option) are never read
// - elements marked data-private / data-sensitive are skipped
// - hidden elements, scripts, styles and embedded frames are skipped
// - output is bounded
// - Shadow DOM (open mode) is traversed

(function () {
  'use strict';

  try {
    var MAX_TEXT_LENGTH = 50000;
    var MAX_SELECTED_LENGTH = 20000;
    var MAX_HEADINGS = 200;
    var MAX_LINKS = 150;
    var MAX_METADATA_VALUE = 1000;
    var SCROLL_MAX_ATTEMPTS = 10;
    var SCROLL_WAIT_MS = 300;

    var BLOCKED_SELECTOR = [
      'script', 'style', 'noscript', 'iframe', 'frame', 'svg', 'canvas',
      'template', 'object', 'embed', 'form', 'input', 'textarea', 'select',
      'option', '[contenteditable="true"]', '[data-private]', '[data-sensitive]',
      '[aria-hidden="true"]', '[hidden]'
    ].join(',');

    var SENSITIVE_HINT = /password|passwd|pwd|credit|card|cvv|cvc|ssn|social.?security|secret|token|api.?key|iban|routing|account.?number|one.?time|otp/i;

    var styleCache = new WeakMap();

    function scrollToBottomIfNeeded() {
      var attempts = 0;
      var lastHeight = 0;
      var maxAttempts = SCROLL_MAX_ATTEMPTS;

      function doScroll() {
        return new Promise(function(resolve) {
          var checkHeight = function() {
            var currentHeight = document.body.scrollHeight;
            if (currentHeight !== lastHeight && attempts < maxAttempts) {
              lastHeight = currentHeight;
              window.scrollTo(0, currentHeight);
              attempts++;
              setTimeout(checkHeight, SCROLL_WAIT_MS);
            } else {
              resolve();
            }
          };
          checkHeight();
        });
      }

      return doScroll();
    }

    function getAllElements(root) {
      var elements = [];
      try {
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
          acceptNode: function (node) { return NodeFilter.FILTER_ACCEPT; }
        });
        var node;
        while ((node = walker.nextNode())) {
          elements.push(node);
          if (node.shadowRoot && node.shadowRoot.mode === 'open') {
            try {
              elements = elements.concat(getAllElements(node.shadowRoot));
            } catch (e) {}
          }
        }
      } catch (e) {}
      return elements;
    }

    function isVisible(el) {
      if (!el || el.nodeType !== 1) return true;
      var cached = styleCache.get(el);
      if (cached !== undefined) return cached;
      var visible = true;
      try {
        var style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          visible = false;
        }
      } catch (e) {
        visible = true;
      }
      styleCache.set(el, visible);
      return visible;
    }

    function isBlocked(el) {
      if (!el || el.nodeType !== 1) return false;
      try {
        if (el.closest && el.closest(BLOCKED_SELECTOR)) return true;
        var hint = [
          el.getAttribute('name') || '',
          el.getAttribute('id') || '',
          el.getAttribute('autocomplete') || '',
          el.getAttribute('aria-label') || '',
          el.getAttribute('placeholder') || ''
        ].join(' ');
        if (SENSITIVE_HINT.test(hint)) return true;
      } catch (e) {}
      return false;
    }

    function blockTextLength(el) {
      try {
        return (el.innerText || el.textContent || '').length;
      } catch (e) {
        return 0;
      }
    }

    function pickRoot() {
      try {
        var selectors = [
          'article', 'main', '[role="main"]', '.post-content', '.article-content',
          '.entry-content', '.article-body', '.post-body', '#content', '.content'
        ];
        var best = null;
        var bestLength = 0;
        var allElements = getAllElements(document.body || document.documentElement);
        for (var i = 0; i < allElements.length; i++) {
          var node = allElements[i];
          var matches = false;
          for (var s = 0; s < selectors.length; s++) {
            try {
              if (node.matches && node.matches(selectors[s])) { matches = true; break; }
            } catch (e) {}
          }
          if (!matches) continue;
          if (!isVisible(node)) continue;
          var length = blockTextLength(node);
          if (length > bestLength) {
            best = node;
            bestLength = length;
          }
        }
        if (best && bestLength >= 300) return best;
      } catch (e) {}
      return document.body || document.documentElement;
    }

    function getReadableText(root) {
      if (!root) return '';
      var allTextNodes = [];
      try {
        var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
          acceptNode: function (node) {
            var parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (isBlocked(parent)) return NodeFilter.FILTER_REJECT;
            if (!isVisible(parent)) return NodeFilter.FILTER_REJECT;
            if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
          }
        });
        var node;
        while ((node = walker.nextNode())) {
          allTextNodes.push(node);
        }
      } catch (e) {}

      var parts = [];
      var total = 0;
      for (var t = 0; t < allTextNodes.length; t++) {
        try {
          var text = allTextNodes[t].textContent.replace(/\s+/g, ' ').trim();
          if (!text) continue;
          parts.push(text);
          total += text.length + 1;
          if (total >= MAX_TEXT_LENGTH) break;
        } catch (e) {}
      }

      var joined = parts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
      return joined.slice(0, MAX_TEXT_LENGTH);
    }

    function getSelectedText() {
      try {
        var selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return undefined;
        var text = selection.toString().replace(/\s+/g, ' ').trim();
        return text ? text.slice(0, MAX_SELECTED_LENGTH) : undefined;
      } catch (e) {
        return undefined;
      }
    }

    function getHeadings() {
      var headings = [];
      var seen = {};
      try {
        var allElements = getAllElements(document.body || document.documentElement);
        for (var i = 0; i < allElements.length && headings.length < MAX_HEADINGS; i++) {
          var el = allElements[i];
          if (el.tagName && el.tagName.match(/^H[1-6]$/i)) {
            if (!isVisible(el) || isBlocked(el)) continue;
            var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (!text || text.length > 300) continue;
            var level = parseInt(el.tagName.charAt(1), 10) || 1;
            var key = level + ':' + text;
            if (seen[key]) continue;
            seen[key] = true;
            headings.push({ level: level, text: text });
          }
        }
      } catch (e) {}
      return headings;
    }

    function getMetadata() {
      var metadata = {};
      try {
        var metas = document.querySelectorAll('meta');
        for (var i = 0; i < metas.length; i++) {
          var meta = metas[i];
          var name = meta.getAttribute('name') || meta.getAttribute('property');
          var content = meta.getAttribute('content');
          if (!name || !content) continue;
          name = name.trim().toLowerCase();
          if (!name || metadata[name]) continue;
          metadata[name] = content.replace(/\s+/g, ' ').trim().slice(0, MAX_METADATA_VALUE);
        }

        var canonical = document.querySelector('link[rel="canonical"]');
        if (canonical && canonical.getAttribute('href')) {
          metadata.canonical = canonical.getAttribute('href');
        }
        metadata.lang = document.documentElement.getAttribute('lang') || 'unknown';
      } catch (e) {}
      return metadata;
    }

    function getLinks() {
      var links = [];
      var seen = {};
      try {
        var allElements = getAllElements(document.body || document.documentElement);
        for (var i = 0; i < allElements.length && links.length < MAX_LINKS; i++) {
          var a = allElements[i];
          if (a.tagName !== 'A') continue;
          if (!isVisible(a) || isBlocked(a)) continue;
          var href = a.getAttribute('href');
          if (!href) continue;
          var text = (a.textContent || '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          try {
            var url = new URL(href, window.location.href);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
            url.username = '';
            url.password = '';
            var key = url.href + '|' + text;
            if (seen[key]) continue;
            seen[key] = true;
            links.push({
              url: url.href.slice(0, 2000),
              text: text.slice(0, 300),
              title: (a.getAttribute('title') || '').slice(0, 300) || undefined
            });
          } catch (e) {}
        }
      } catch (e) {}
      return links;
    }

    function getAccessibility(headings, selectedText) {
      var landmarks = 0;
      var images = 0;
      var withAlt = 0;
      try {
        var allElements = getAllElements(document.body || document.documentElement);
        for (var i = 0; i < allElements.length; i++) {
          var el = allElements[i];
          if (el.tagName === 'IMG') {
            images++;
            if ((el.getAttribute('alt') || '').trim()) withAlt++;
          }
          var role = el.getAttribute('role');
          if (role && ['banner', 'navigation', 'main', 'contentinfo', 'complementary'].includes(role)) {
            landmarks++;
          }
          var tag = el.tagName && el.tagName.toLowerCase();
          if (['header', 'nav', 'main', 'footer', 'aside'].includes(tag)) {
            landmarks++;
          }
        }
      } catch (e) {}
      return {
        language: (document.documentElement.getAttribute('lang') || 'unknown'),
        landmarkCount: landmarks,
        imagesTotal: images,
        imagesWithAlt: withAlt,
        headingCount: headings.length,
        hasSelection: Boolean(selectedText)
      };
    }

    // Scroll to bottom for infinite scroll pages before extracting, then
    // restore the user's original scroll position so reading a page with the
    // agent never leaves the tab at the bottom or breaks scroll-driven UI.
    var originalScrollX = window.scrollX;
    var originalScrollY = window.scrollY;
    return scrollToBottomIfNeeded().then(function() {
      var root = pickRoot();
      var headings = getHeadings();
      var selectedText = getSelectedText();
      var metadata = getMetadata();
      var title = (document.title || '').trim();
      if (!title) {
        var ogTitle = metadata['og:title'] || metadata['twitter:title'];
        title = ogTitle || (headings[0] && headings[0].text) || window.location.href;
      }

      var result = {
        url: window.location.href,
        title: title.slice(0, 500),
        readableText: getReadableText(root),
        selectedText: selectedText,
        headings: headings,
        metadata: metadata,
        links: getLinks(),
        accessibility: getAccessibility(headings, selectedText),
        timestamp: Date.now(),
        readyState: document.readyState
      };

      try {
        window.scrollTo(originalScrollX, originalScrollY);
      } catch (e) {}

      return JSON.stringify(result);
    });

  } catch (error) {
    return Promise.resolve(JSON.stringify({
      url: (typeof window !== 'undefined' && window.location) ? window.location.href : '',
      title: (typeof document !== 'undefined' && document.title) ? document.title : '',
      readableText: '',
      headings: [],
      metadata: {},
      links: [],
      accessibility: {},
      timestamp: Date.now(),
      error: String(error && error.message ? error.message : error)
    }));
  }
})();