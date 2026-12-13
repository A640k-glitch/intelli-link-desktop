import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clampHistoryDelta,
  clampZoomFactor,
  isAllowedBrowserNavigation,
  normalizeBounds,
  stripWindowsVerbatimPrefix,
  validateBrowserUrl,
  validateExternalUrl,
  validateTabId,
} from './validators.mjs';

describe('validateTabId', () => {
  it('accepts alphanumeric, hyphen, and underscore tab ids up to 64 chars', () => {
    assert.equal(validateTabId('bt-123_abc'), 'browser-bt-123_abc');
    assert.equal(validateTabId('a'.repeat(64)), `browser-${'a'.repeat(64)}`);
  });

  it('rejects empty, overly long, or invalid-character tab ids', () => {
    for (const bad of ['', 'a'.repeat(65), 'tab with space', '../escape', 'tab/1', 'tab:1', null, undefined, 123]) {
      assert.throws(() => validateTabId(bad), /Invalid browser tab id\./);
    }
  });
});

describe('validateBrowserUrl', () => {
  it('accepts http and https URLs', () => {
    assert.equal(validateBrowserUrl('https://example.com/path?q=1'), 'https://example.com/path?q=1');
    assert.equal(validateBrowserUrl('http://127.0.0.1:8080/'), 'http://127.0.0.1:8080/');
  });

  it('rejects non-http(s) schemes with matching browser_view.rs message', () => {
    assert.throws(
      () => validateBrowserUrl('file:///C:/Windows/win.ini'),
      /The in-app browser opens http and https pages, not file: links\./,
    );
    assert.throws(
      () => validateBrowserUrl('javascript:alert(1)'),
      /The in-app browser opens http and https pages, not javascript: links\./,
    );
  });

  it('rejects malformed URLs', () => {
    assert.throws(() => validateBrowserUrl('not a url'), /Not a web address:/);
    assert.throws(() => validateBrowserUrl(''), /Not a web address:/);
  });
});

describe('isAllowedBrowserNavigation', () => {
  it('allows http, https, about, and blob schemes', () => {
    assert.equal(isAllowedBrowserNavigation('https://openai.com'), true);
    assert.equal(isAllowedBrowserNavigation('http://localhost:3000'), true);
    assert.equal(isAllowedBrowserNavigation('about:blank'), true);
    assert.equal(isAllowedBrowserNavigation('blob:https://example.com/123'), true);
  });

  it('denies file, javascript, data, and invalid URLs', () => {
    assert.equal(isAllowedBrowserNavigation('file:///C:/secret.txt'), false);
    assert.equal(isAllowedBrowserNavigation('javascript:void(0)'), false);
    assert.equal(isAllowedBrowserNavigation('data:text/html,hi'), false);
    assert.equal(isAllowedBrowserNavigation('not-a-url'), false);
  });
});

describe('validateExternalUrl', () => {
  it('accepts clean http and https URLs with host', () => {
    assert.equal(validateExternalUrl('https://claude.ai/login'), 'https://claude.ai/login');
    assert.equal(validateExternalUrl('http://127.0.0.1:1455/callback'), 'http://127.0.0.1:1455/callback');
  });

  it('rejects invalid URLs', () => {
    assert.throws(() => validateExternalUrl(':::bad'), /That address is not a valid URL/);
  });

  it('rejects non-http(s) URLs and URLs with embedded credentials', () => {
    assert.throws(() => validateExternalUrl('file:///C:/a.exe'), /Only valid HTTP and HTTPS links can be opened\./);
    assert.throws(
      () => validateExternalUrl('https://user:pass@example.com/'),
      /Only valid HTTP and HTTPS links can be opened\./,
    );
    assert.throws(
      () => validateExternalUrl('https://user@example.com/'),
      /Only valid HTTP and HTTPS links can be opened\./,
    );
  });
});

describe('clampZoomFactor', () => {
  it('clamps finite numbers to [0.6, 1.6] and defaults non-finite values to 1.0', () => {
    assert.equal(clampZoomFactor(1.25), 1.25);
    assert.equal(clampZoomFactor(0.2), 0.6);
    assert.equal(clampZoomFactor(3.0), 1.6);
    assert.equal(clampZoomFactor(Number.NaN), 1.0);
    assert.equal(clampZoomFactor(Number.POSITIVE_INFINITY), 1.0);
  });
});

describe('clampHistoryDelta', () => {
  it('truncates and clamps delta to [-50, 50]', () => {
    assert.equal(clampHistoryDelta(-1), -1);
    assert.equal(clampHistoryDelta(100), 50);
    assert.equal(clampHistoryDelta(-99), -50);
    assert.equal(clampHistoryDelta(1.9), 1);
    assert.equal(clampHistoryDelta(Number.NaN), 0);
  });
});

describe('normalizeBounds', () => {
  it('rounds coordinates to integers and enforces minimum 1x1 dimensions', () => {
    assert.deepEqual(normalizeBounds({ x: 10.6, y: 42.2, width: 400.4, height: 600.8 }), {
      x: 11,
      y: 42,
      width: 400,
      height: 601,
    });
    assert.deepEqual(normalizeBounds({ x: 0, y: 0, width: 0, height: -5 }), {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    });
  });
});

describe('stripWindowsVerbatimPrefix', () => {
  it('strips \\\\?\\ and converts \\\\?\\UNC\\ prefixes for Explorer', () => {
    assert.equal(stripWindowsVerbatimPrefix('\\\\?\\C:\\Users\\demo\\file.txt'), 'C:\\Users\\demo\\file.txt');
    assert.equal(stripWindowsVerbatimPrefix('\\\\?\\UNC\\server\\share\\file.txt'), '\\\\server\\share\\file.txt');
    assert.equal(stripWindowsVerbatimPrefix('C:\\normal\\path'), 'C:\\normal\\path');
  });
});
