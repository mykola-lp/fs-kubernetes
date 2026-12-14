import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const MAX_HTML_BYTES = 900 * 1024;
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 15_000;

function ipv4ToNumber(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }

  return parts.reduce((value, part) => ((value << 8) | part) >>> 0, 0);
}

function isInIpv4Range(address, network, prefix) {
  const ip = ipv4ToNumber(address);
  const base = ipv4ToNumber(network);
  if (ip === null || base === null) return false;

  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ip & mask) === (base & mask);
}

export function isPublicIpAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const blockedRanges = [
      ['0.0.0.0', 8],
      ['10.0.0.0', 8],
      ['100.64.0.0', 10],
      ['127.0.0.0', 8],
      ['169.254.0.0', 16],
      ['172.16.0.0', 12],
      ['192.0.0.0', 24],
      ['192.0.2.0', 24],
      ['192.88.99.0', 24],
      ['192.168.0.0', 16],
      ['198.18.0.0', 15],
      ['198.51.100.0', 24],
      ['203.0.113.0', 24],
      ['224.0.0.0', 4],
      ['240.0.0.0', 4],
    ];

    return !blockedRanges.some(([network, prefix]) => isInIpv4Range(address, network, prefix));
  }

  if (family === 6) {
    const normalized = address.toLowerCase().split('%')[0];
    if (normalized === '::' || normalized === '::1' || normalized.startsWith('::ffff:')) return false;

    const firstSegment = Number.parseInt(normalized.split(':')[0] || '0', 16);
    const isGlobalUnicast = firstSegment >= 0x2000 && firstSegment <= 0x3fff;
    const isSpecialUseRange = normalized.startsWith('2001:db8:') || normalized.startsWith('2002:');

    return isGlobalUnicast && !isSpecialUseRange;
  }

  return false;
}

export async function validatePublicHttpUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('website_url must be a valid absolute URL.');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only http:// and https:// URLs are supported.');
  }
  if (url.username || url.password) {
    throw new Error('URLs containing credentials are not supported.');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('Local and internal hostnames are not allowed.');
  }

  const family = isIP(hostname);
  const addresses = family
    ? [{ address: hostname }]
    : await lookup(hostname, { all: true, verbatim: true });

  if (!addresses.length || addresses.some(({ address }) => !isPublicIpAddress(address))) {
    throw new Error('The URL must resolve only to public IP addresses.');
  }

  return url;
}

function escapeAttribute(value) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

export function addBaseHref(html, baseUrl) {
  if (/<base\s/i.test(html)) return html;

  const baseTag = `<base href="${escapeAttribute(baseUrl)}">`;
  const headTag = /<head\b[^>]*>/i;
  const htmlTag = /<html\b[^>]*>/i;

  if (headTag.test(html)) {
    return html.replace(headTag, (match) => `${match}\n${baseTag}`);
  }
  if (htmlTag.test(html)) {
    return html.replace(htmlTag, (match) => `${match}\n<head>${baseTag}</head>`);
  }

  return `${baseTag}\n${html}`;
}

export function patchExampleDomainLanguages(html, sourceUrl) {
  const hostname = new URL(sourceUrl).hostname.toLowerCase();

  if (hostname !== 'example.com' && hostname !== 'www.example.com') {
    return html;
  }

  const patchScript = `<script>
    (() => {
      const paragraphs = Array.from(document.querySelectorAll('p[lang]'));

      const languageOf = (paragraph) =>
        paragraph.lang.toLowerCase().split('-')[0];

      const russianParagraphs = paragraphs.filter(
        (paragraph) => languageOf(paragraph) === 'ru',
      );

      if (russianParagraphs.length === 0) return;

      const hasUkrainian = paragraphs.some(
        (paragraph) => languageOf(paragraph) === 'uk',
      );

      if (!hasUkrainian) {
        const ukrainianParagraph = document.createElement('p');

        ukrainianParagraph.lang = 'uk';
        ukrainianParagraph.textContent =
          'Цей домен призначений для використання в прикладах документації без потреби отримувати попередній дозвіл. Це не сервіс; не рекомендується використовувати його для тестування та моніторингу.';

        russianParagraphs[0].insertAdjacentElement('afterend', ukrainianParagraph);
      }

      russianParagraphs.forEach((paragraph) => paragraph.remove());
    })();
  </script>`;

  if (/<\/body\s*>/i.test(html)) {
    return html.replace(/<\/body\s*>/i, `${patchScript}\n</body>`);
  }

  return `${html}\n${patchScript}`;
}

async function readLimitedResponse(response) {
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_HTML_BYTES) {
    throw new Error(`The downloaded page exceeds the ${MAX_HTML_BYTES} byte ConfigMap limit.`);
  }

  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      totalBytes += value.byteLength;
      if (totalBytes > MAX_HTML_BYTES) {
        await reader.cancel();
        throw new Error(`The downloaded page exceeds the ${MAX_HTML_BYTES} byte ConfigMap limit.`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchWebsiteHtml(sourceUrl) {
  let currentUrl = await validatePublicHttpUrl(sourceUrl);

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = await fetch(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'user-agent': 'DummySiteController/1.0',
      },
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error(`HTTP ${response.status} response did not include Location.`);
      if (redirects === MAX_REDIRECTS) throw new Error('The website exceeded the redirect limit.');
      currentUrl = await validatePublicHttpUrl(new URL(location, currentUrl).toString());
      continue;
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`The source website returned HTTP ${response.status}.`);
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
      await response.body?.cancel();
      throw new Error(`Expected an HTML response, received ${contentType || 'an unknown content type'}.`);
    }

    const downloadedHtml = await readLimitedResponse(response);
    const htmlWithBase = addBaseHref(downloadedHtml, currentUrl.toString());
    const html = patchExampleDomainLanguages(htmlWithBase, currentUrl.toString());

    if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
      throw new Error(`The HTML page plus its base URL exceeds the ${MAX_HTML_BYTES} byte ConfigMap limit.`);
    }

    return { html, finalUrl: currentUrl.toString() };
  }

  throw new Error('The website could not be downloaded.');
}
