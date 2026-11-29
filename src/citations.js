/**
 * Public scholarly DOI & citation lookup + BibTeX generator/parser.
 *
 * Connects directly from the browser (CORS-enabled, zero API keys required) to:
 *   1. Crossref REST API (`https://api.crossref.org/works/...`) — primary DOI & keyword search
 *   2. DataCite REST API (`https://api.datacite.org/dois/...`) — fallback for Zenodo/arXiv/dataset DOIs
 *   3. DOI Content Negotiation (`https://doi.org/...`, `Accept: application/x-bibtex`) — final fallback
 *
 * @typedef {object} CitationResult
 * @property {string} key
 * @property {string} type
 * @property {string} title
 * @property {string[]} authors
 * @property {string} year
 * @property {string} venue
 * @property {string} doi
 * @property {string} url
 * @property {string} bibtex
 * @property {'crossref' | 'datacite' | 'doi.org' | 'local'} source
 */

const CROSSREF_API_BASE = 'https://api.crossref.org/works';
const DATACITE_API_BASE = 'https://api.datacite.org/dois';
const DOI_RESOLVER_BASE = 'https://doi.org';

const DOI_REGEX = /\b(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)\b/;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'for', 'to', 'and', 'or', 'with', 'by', 'from', 'at', 'as', 'is', 'are',
  'el', 'la', 'los', 'las', 'de', 'del', 'en', 'un', 'una', 'para', 'con', 'por', 'sobre',
]);

/**
 * Extracts and normalizes a DOI string from raw user input
 * (accepts `10.xxxx/...`, `doi:10.xxxx/...`, `https://doi.org/10.xxxx/...`, `http://dx.doi.org/10.xxxx/...`).
 * Returns `null` if the input does not contain a valid DOI.
 *
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
export function normalizeDoi(raw) {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;

  cleaned = cleaned
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();

  const match = DOI_REGEX.exec(cleaned);
  if (!match) return null;

  // Strip common trailing punctuation from pasted prose/citations
  let doi = match[1].replace(/[.,;]+$/, '');
  // Balance trailing closing parenthesis/bracket if unmatched
  while (doi.endsWith(')') && (doi.match(/\(/g) || []).length < (doi.match(/\)/g) || []).length) {
    doi = doi.slice(0, -1);
  }
  while (doi.endsWith(']') && (doi.match(/\[/g) || []).length < (doi.match(/\]/g) || []).length) {
    doi = doi.slice(0, -1);
  }

  return /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : null;
}

/**
 * Maps Crossref / DataCite resource types to standard BibTeX entry types.
 * @param {string | null | undefined} rawType
 * @returns {string}
 */
export function mapWorkTypeToBibtex(rawType) {
  const t = String(rawType || '').toLowerCase();
  switch (t) {
    case 'journal-article':
    case 'journalarticle':
    case 'article':
    case 'article-journal':
      return 'article';
    case 'proceedings-article':
    case 'conference-paper':
    case 'paper-conference':
    case 'conferencepaper':
      return 'inproceedings';
    case 'book':
    case 'monograph':
    case 'edited-book':
    case 'reference-book':
      return 'book';
    case 'book-chapter':
    case 'book-section':
    case 'book-part':
    case 'chapter':
      return 'incollection';
    case 'dissertation':
    case 'thesis':
      return 'phdthesis';
    case 'report':
    case 'techreport':
      return 'techreport';
    case 'posted-content':
    case 'preprint':
    case 'dataset':
    case 'software':
    default:
      return 'misc';
  }
}

/**
 * Strips HTML/XML tags occasionally present in Crossref titles (e.g. `<i>`, `<scp>`).
 * @param {string} value
 * @returns {string}
 */
function stripMarkup(value) {
  return String(value || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Escapes special LaTeX/BibTeX characters in field values while preserving clean text.
 * @param {string} value
 * @returns {string}
 */
export function escapeBibtexValue(value) {
  return stripMarkup(value)
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

/**
 * Converts a string to lowercase ASCII slug letters/digits for BibTeX citation keys.
 * @param {string} str
 * @returns {string}
 */
function toAsciiSlug(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Generates a clean deterministic BibTeX citation key (e.g. `knuth1984texbook`).
 * @param {{ authors?: string[], year?: string, title?: string, doi?: string }} meta
 * @returns {string}
 */
export function generateCitationKey(meta) {
  const firstAuthor = Array.isArray(meta.authors) && meta.authors[0] ? meta.authors[0] : '';
  // Authors are formatted as "Family, Given" or "Given Family"
  const familyPart = firstAuthor.includes(',')
    ? firstAuthor.split(',')[0]
    : firstAuthor.split(/\s+/).pop() || '';
  const authorSlug = toAsciiSlug(familyPart) || 'ref';

  const yearMatch = String(meta.year || '').match(/\d{4}/);
  const yearSlug = yearMatch ? yearMatch[0] : 'nd';

  const words = stripMarkup(meta.title || '')
    .split(/[^A-Za-z0-9\u00C0-\u024F]+/)
    .map((w) => toAsciiSlug(w))
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  const titleSlug = words[0] ? words[0].slice(0, 14) : '';

  return `${authorSlug}${yearSlug}${titleSlug}`;
}

/**
 * Formats structured metadata into a clean BibTeX entry string.
 *
 * @param {{
 *   key?: string,
 *   type?: string,
 *   title?: string,
 *   authors?: string[],
 *   year?: string,
 *   venue?: string,
 *   volume?: string,
 *   number?: string,
 *   pages?: string,
 *   publisher?: string,
 *   doi?: string,
 *   url?: string,
 * }} meta
 * @returns {string}
 */
export function formatBibtexEntry(meta) {
  const entryType = meta.type || 'misc';
  const key = meta.key || generateCitationKey(meta);
  const fields = [];

  if (Array.isArray(meta.authors) && meta.authors.length > 0) {
    fields.push(['author', meta.authors.map((a) => escapeBibtexValue(a)).join(' and ')]);
  }
  if (meta.title) {
    fields.push(['title', `{${escapeBibtexValue(meta.title)}}`]);
  }
  if (meta.venue) {
    const venueField =
      entryType === 'inproceedings' || entryType === 'incollection' ? 'booktitle' : 'journal';
    fields.push([venueField, escapeBibtexValue(meta.venue)]);
  }
  if (meta.publisher && entryType !== 'article') {
    fields.push(['publisher', escapeBibtexValue(meta.publisher)]);
  }
  if (meta.year) {
    fields.push(['year', String(meta.year).trim()]);
  }
  if (meta.volume) {
    fields.push(['volume', escapeBibtexValue(String(meta.volume))]);
  }
  if (meta.number) {
    fields.push(['number', escapeBibtexValue(String(meta.number))]);
  }
  if (meta.pages) {
    fields.push(['pages', escapeBibtexValue(String(meta.pages)).replace(/-/g, '--').replace(/--+/g, '--')]);
  }
  if (meta.doi) {
    // DOIs should remain verbatim inside BibTeX doi field (do not escape underscores/slashes)
    fields.push(['doi', String(meta.doi).trim()]);
  }
  if (meta.url) {
    fields.push(['url', String(meta.url).trim()]);
  }

  const lines = [`@${entryType}{${key},`];
  fields.forEach(([fieldName, fieldVal], idx) => {
    const comma = idx < fields.length - 1 ? ',' : '';
    lines.push(`  ${fieldName.padEnd(9)} = {${fieldVal}}${comma}`);
  });
  lines.push('}');
  return lines.join('\n');
}

/**
 * Extracts year string from a Crossref work payload.
 * @param {any} work
 * @returns {string}
 */
function extractCrossrefYear(work) {
  const candidates = [
    work?.published?.['date-parts']?.[0]?.[0],
    work?.['published-print']?.['date-parts']?.[0]?.[0],
    work?.['published-online']?.['date-parts']?.[0]?.[0],
    work?.issued?.['date-parts']?.[0]?.[0],
    work?.created?.['date-parts']?.[0]?.[0],
  ];
  for (const c of candidates) {
    if (c != null && /^\d{4}$/.test(String(c))) {
      return String(c);
    }
  }
  return '';
}

/**
 * Normalizes a Crossref REST API work object into a `CitationResult`.
 * @param {any} work
 * @returns {CitationResult}
 */
export function normalizeCrossrefWork(work) {
  const rawAuthors = Array.isArray(work?.author) ? work.author : [];
  const authors = rawAuthors
    .map((a) => {
      if (a?.family && a?.given) return `${stripMarkup(a.family)}, ${stripMarkup(a.given)}`;
      if (a?.family) return stripMarkup(a.family);
      if (a?.name) return stripMarkup(a.name);
      return '';
    })
    .filter(Boolean);

  const title = stripMarkup(
    Array.isArray(work?.title) ? work.title[0] || '' : work?.title || 'Untitled'
  );
  const venue = stripMarkup(
    Array.isArray(work?.['container-title'])
      ? work['container-title'][0] || ''
      : work?.['container-title'] || ''
  );
  const year = extractCrossrefYear(work);
  const doi = normalizeDoi(work?.DOI || '') || String(work?.DOI || '').trim();
  const type = mapWorkTypeToBibtex(work?.type);
  const url = typeof work?.URL === 'string' && work.URL ? work.URL : doi ? `${DOI_RESOLVER_BASE}/${doi}` : '';

  const meta = {
    type,
    title,
    authors,
    year,
    venue,
    volume: work?.volume ? String(work.volume) : '',
    number: work?.issue ? String(work.issue) : '',
    pages: work?.page ? String(work.page) : '',
    publisher: work?.publisher ? stripMarkup(work.publisher) : '',
    doi,
    url,
  };
  const key = generateCitationKey(meta);
  const bibtex = formatBibtexEntry({ ...meta, key });

  return {
    key,
    type,
    title,
    authors,
    year,
    venue,
    doi,
    url,
    bibtex,
    source: 'crossref',
  };
}

/**
 * Normalizes a DataCite REST API payload (`data.attributes`) into a `CitationResult`.
 * @param {any} data
 * @returns {CitationResult}
 */
export function normalizeDataciteWork(data) {
  const attrs = data?.attributes || data || {};
  const creators = Array.isArray(attrs.creators) ? attrs.creators : [];
  const authors = creators
    .map((c) => {
      if (c?.familyName && c?.givenName) return `${stripMarkup(c.familyName)}, ${stripMarkup(c.givenName)}`;
      if (c?.name) return stripMarkup(c.name);
      return '';
    })
    .filter(Boolean);

  const title = stripMarkup(
    Array.isArray(attrs.titles) ? attrs.titles[0]?.title || '' : attrs.title || 'Untitled'
  );
  const venue = stripMarkup(attrs.container?.title || attrs.publisher || '');
  const year = attrs.publicationYear ? String(attrs.publicationYear) : '';
  const doi = normalizeDoi(attrs.doi || '') || String(attrs.doi || '').trim();
  const rawType = attrs.types?.bibtex || attrs.types?.resourceTypeGeneral || 'misc';
  const type = mapWorkTypeToBibtex(rawType);
  const url = typeof attrs.url === 'string' && attrs.url ? attrs.url : doi ? `${DOI_RESOLVER_BASE}/${doi}` : '';

  const meta = {
    type,
    title,
    authors,
    year,
    venue,
    volume: attrs.container?.volume ? String(attrs.container.volume) : '',
    number: attrs.container?.issue ? String(attrs.container.issue) : '',
    pages:
      attrs.container?.firstPage && attrs.container?.lastPage
        ? `${attrs.container.firstPage}--${attrs.container.lastPage}`
        : attrs.container?.firstPage || '',
    publisher: attrs.publisher ? stripMarkup(attrs.publisher) : '',
    doi,
    url,
  };
  const key = generateCitationKey(meta);
  const bibtex = formatBibtexEntry({ ...meta, key });

  return {
    key,
    type,
    title,
    authors,
    year,
    venue,
    doi,
    url,
    bibtex,
    source: 'datacite',
  };
}

/**
 * Parses BibTeX entries (`@type{key, ...}`) from a `.bib` file string.
 * Extracts entry type, citation key, title, author, year, and doi for listing & deduplication.
 *
 * @param {string} bibText
 * @returns {Array<{ key: string, type: string, title: string, author: string, year: string, doi: string }>}
 */
export function parseBibtexEntries(bibText) {
  if (typeof bibText !== 'string' || !bibText.trim()) return [];
  const results = [];
  const headerRe = /@([a-zA-Z]+)\s*[{(]\s*([^,\s{}]+)\s*,/g;
  let match;

  while ((match = headerRe.exec(bibText)) !== null) {
    const type = match[1].toLowerCase();
    if (type === 'comment' || type === 'preamble' || type === 'string') {
      continue;
    }
    const key = match[2].trim();
    const openBrace = bibText[match.index + match[0].indexOf('{')] === '{' ? '{' : '(';
    const closeBrace = openBrace === '{' ? '}' : ')';

    // Walk balanced delimiters to isolate this entry's body
    let depth = 1;
    let pos = match.index + match[0].length;
    while (pos < bibText.length && depth > 0) {
      const ch = bibText[pos];
      if (ch === openBrace) depth++;
      else if (ch === closeBrace) depth--;
      pos++;
    }

    const body = bibText.slice(match.index + match[0].length, Math.max(match.index + match[0].length, pos - 1));

    const extractField = (fieldName) => {
      const re = new RegExp(`(?:^|[,\\s])${fieldName}\\s*=\\s*(?:"([^"]*)"|\\{((?:[^{}]|\\{[^{}]*\\})*)\\}|(\\d+))`, 'i');
      const fm = re.exec(body);
      if (!fm) return '';
      return stripMarkup((fm[1] ?? fm[2] ?? fm[3] ?? '').replace(/[{}]/g, ''));
    };

    results.push({
      key,
      type,
      title: extractField('title'),
      author: extractField('author'),
      year: extractField('year'),
      doi: normalizeDoi(extractField('doi')) || extractField('doi'),
    });

    headerRe.lastIndex = pos;
  }

  return results;
}

/**
 * Appends a BibTeX citation entry to existing `.bib` text with deduplication.
 * - If an entry with the same DOI already exists, returns `{ added: false, duplicate: true, key: existingKey, content: existingBibText }`.
 * - If an entry with the same citation key (different DOI) exists, disambiguates key with `a`, `b`, ... suffix.
 *
 * @param {string} existingBibText
 * @param {CitationResult} entry
 * @returns {{ added: boolean, duplicate: boolean, key: string, content: string }}
 */
export function appendBibtexEntry(existingBibText, entry) {
  const baseText = typeof existingBibText === 'string' ? existingBibText : '';
  const existing = parseBibtexEntries(baseText);
  const incomingDoi = normalizeDoi(entry.doi || '')?.toLowerCase() || '';

  if (incomingDoi) {
    const sameDoi = existing.find((e) => (normalizeDoi(e.doi) || e.doi).toLowerCase() === incomingDoi);
    if (sameDoi) {
      return {
        added: false,
        duplicate: true,
        key: sameDoi.key,
        content: baseText,
      };
    }
  }

  const existingKeys = new Set(existing.map((e) => e.key));
  let finalKey = entry.key || 'ref';
  let bibtexText = entry.bibtex;

  if (existingKeys.has(finalKey)) {
    // Check if exact same title+year -> treat as duplicate
    const matchSame = existing.find(
      (e) =>
        e.key === finalKey &&
        e.title &&
        entry.title &&
        toAsciiSlug(e.title) === toAsciiSlug(entry.title)
    );
    if (matchSame) {
      return {
        added: false,
        duplicate: true,
        key: matchSame.key,
        content: baseText,
      };
    }
    const suffixes = 'abcdefghijklmnopqrstuvwxyz';
    let found = false;
    for (let i = 0; i < suffixes.length; i++) {
      const candidate = `${finalKey}${suffixes[i]}`;
      if (!existingKeys.has(candidate)) {
        finalKey = candidate;
        found = true;
        break;
      }
    }
    if (!found) {
      let n = 2;
      while (existingKeys.has(`${finalKey}${n}`)) n++;
      finalKey = `${finalKey}${n}`;
    }
    bibtexText = bibtexText.replace(/^(@[a-zA-Z]+\{)[^,]+(,)/, `$1${finalKey}$2`);
  }

  const trimmed = baseText.trimEnd();
  const nextContent = trimmed ? `${trimmed}\n\n${bibtexText.trim()}\n` : `${bibtexText.trim()}\n`;

  return {
    added: true,
    duplicate: false,
    key: finalKey,
    content: nextContent,
  };
}

/**
 * Looks up a single citation by DOI using Crossref -> DataCite -> doi.org content negotiation.
 *
 * @param {string} rawDoi
 * @param {{ signal?: AbortSignal, fetchFn?: typeof fetch }} [options]
 * @returns {Promise<CitationResult>}
 */
export async function lookupCitationByDoi(rawDoi, options = {}) {
  const doi = normalizeDoi(rawDoi);
  if (!doi) {
    throw new Error('Invalid DOI format. Example: 10.1145/3290605.3300233');
  }

  const fetchImpl = options.fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    throw new Error('Fetch API is unavailable in this environment.');
  }

  // 1. Crossref REST API (CORS *, structured JSON)
  try {
    const crossrefUrl = `${CROSSREF_API_BASE}/${encodeURIComponent(doi)}`;
    const resp = await fetchImpl(crossrefUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: options.signal,
    });
    if (resp.ok) {
      const json = await resp.json();
      if (json?.message) {
        return normalizeCrossrefWork(json.message);
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    // Fall through to DataCite
  }

  // 2. DataCite REST API (CORS *, covers Zenodo, arXiv DOIs, datasets)
  try {
    const dataciteUrl = `${DATACITE_API_BASE}/${encodeURIComponent(doi)}`;
    const resp = await fetchImpl(dataciteUrl, {
      method: 'GET',
      headers: { Accept: 'application/vnd.api+json, application/json' },
      signal: options.signal,
    });
    if (resp.ok) {
      const json = await resp.json();
      if (json?.data) {
        return normalizeDataciteWork(json.data);
      }
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    // Fall through to doi.org content negotiation
  }

  // 3. DOI Content Negotiation (official BibTeX directly from doi.org)
  const resolverUrl = `${DOI_RESOLVER_BASE}/${encodeURIComponent(doi)}`;
  const resp = await fetchImpl(resolverUrl, {
    method: 'GET',
    headers: { Accept: 'application/x-bibtex; charset=utf-8' },
    signal: options.signal,
  });

  if (!resp.ok) {
    if (resp.status === 404) {
      throw new Error(`DOI "${doi}" was not found in Crossref, DataCite, or doi.org.`);
    }
    throw new Error(`DOI lookup failed (HTTP ${resp.status}).`);
  }

  const rawBibtex = (await resp.text()).trim();
  const parsed = parseBibtexEntries(rawBibtex)[0];
  if (!parsed) {
    throw new Error(`DOI "${doi}" did not return valid BibTeX metadata.`);
  }

  return {
    key: parsed.key,
    type: parsed.type,
    title: parsed.title || doi,
    authors: parsed.author ? parsed.author.split(/\s+and\s+/i).filter(Boolean) : [],
    year: parsed.year || '',
    venue: '',
    doi,
    url: `${DOI_RESOLVER_BASE}/${doi}`,
    bibtex: rawBibtex,
    source: 'doi.org',
  };
}

/**
 * Searches scholarly citations by DOI (exact) or by title/author keywords (Crossref).
 *
 * @param {string} rawQuery
 * @param {{ limit?: number, signal?: AbortSignal, fetchFn?: typeof fetch }} [options]
 * @returns {Promise<{ mode: 'doi' | 'search', results: CitationResult[] }>}
 */
export async function searchCitations(rawQuery, options = {}) {
  const trimmed = String(rawQuery || '').trim();
  if (!trimmed) {
    return { mode: 'search', results: [] };
  }

  const doi = normalizeDoi(trimmed);
  if (doi) {
    const result = await lookupCitationByDoi(doi, options);
    return { mode: 'doi', results: [result] };
  }

  const fetchImpl = options.fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    throw new Error('Fetch API is unavailable in this environment.');
  }

  const limit = Math.min(Math.max(1, Number(options.limit) || 6), 10);
  const params = new URLSearchParams({
    query: trimmed,
    rows: String(limit),
    select:
      'DOI,title,author,container-title,issued,published,published-print,published-online,created,type,volume,issue,page,publisher,URL',
  });

  const resp = await fetchImpl(`${CROSSREF_API_BASE}?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: options.signal,
  });

  if (!resp.ok) {
    throw new Error(`Citation search failed (HTTP ${resp.status}).`);
  }

  const json = await resp.json();
  const items = Array.isArray(json?.message?.items) ? json.message.items : [];
  const results = items
    .filter((item) => item && (item.DOI || (Array.isArray(item.title) && item.title.length > 0)))
    .map((item) => normalizeCrossrefWork(item));

  return { mode: 'search', results };
}
