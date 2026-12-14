import assert from 'node:assert/strict';
import test from 'node:test';
import { addBaseHref, isPublicIpAddress } from './website.js';

test('rejects private, loopback and reserved IPv4 addresses', () => {
  for (const address of ['10.0.0.1', '127.0.0.1', '169.254.10.10', '192.168.1.5', '172.20.0.1']) {
    assert.equal(isPublicIpAddress(address), false, `${address} should not be public`);
  }
});

test('accepts a public IPv4 address', () => {
  assert.equal(isPublicIpAddress('93.184.216.34'), true);
});

test('rejects local and non-global IPv6 addresses', () => {
  for (const address of ['::1', 'fc00::1', 'fe80::1', '2001:db8::1', '2002:7f00:1::']) {
    assert.equal(isPublicIpAddress(address), false, `${address} should not be public`);
  }
});

test('adds a base element inside an existing head', () => {
  const result = addBaseHref('<html><head><title>Example</title></head><body>Hello</body></html>', 'https://example.com/');
  assert.match(result, /<head>\s*<base href="https:\/\/example\.com\/">/);
});

test('does not add a second base element', () => {
  const html = '<html><head><base href="https://origin.example/"></head></html>';
  assert.equal(addBaseHref(html, 'https://example.com/'), html);
});
