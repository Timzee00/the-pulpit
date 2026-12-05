import { PULPITPEDIA } from './pedia-library.mjs';
import { protect } from './access.mjs';
const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";
const WIKI_API = "https://en.wikipedia.org/w/api.php";
const LOC_API = "https://www.loc.gov/search/";
const IA_API = "https://archive.org/advancedsearch.php";
const REQUEST_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const researchCache = new Map();

const headers = () => ({
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
});

const respond = (status, body) => ({
  statusCode: status,
  headers: { "Content-Type": "application/json; charset=utf-8", ...headers() },
  body: JSON.stringify(body),
});

function cleanText(value, max = 700) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

async function fetchJson(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { headers: { "User-Agent": "ThePulpit/1.0 research; contact via project site", Accept: "application/json" }, signal: controller.signal });
  } catch (err) {
    if (err.name === "AbortError") throw new Error("Reference service timed out.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error(`Reference service returned HTTP ${res.status}`);
  return data;
}

async function wikipediaSearch(q, timeoutMs = REQUEST_TIMEOUT_MS) {
  const url = `${WIKI_API}?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=6&format=json&origin=*`;
  const data = await fetchJson(url, timeoutMs);
  const hits = Array.isArray(data?.query?.search) ? data.query.search : [];
  return hits.map(h => ({
    title: cleanText(h.title, 180),
    description: cleanText(h.snippet.replace(/<[^>]+>/g, " "), 500),
    type: "Secondary reference",
    publisher: "Wikimedia / Wikipedia",
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, "_"))}`,
  }));
}

async function locSearch(q, timeoutMs = REQUEST_TIMEOUT_MS) {
  const url = `${LOC_API}?q=${encodeURIComponent(q)}&fo=json&c=6`;
  const data = await fetchJson(url, timeoutMs);
  const docs = Array.isArray(data?.results) ? data.results : [];
  return docs.map(d => ({
    title: cleanText(d.title || d.id || "Library of Congress record", 180),
    description: cleanText(Array.isArray(d.description) ? d.description.join(" ") : d.description, 500),
    type: "Library / archival record",
    publisher: "Library of Congress",
    url: d.id || "https://www.loc.gov/",
  }));
}

async function archiveSearch(q, timeoutMs = REQUEST_TIMEOUT_MS) {
  const params = new URLSearchParams({
    q: `title:(${q}) OR description:(${q})`,
    fl: "identifier,title,description,creator,date",
    rows: "6",
    output: "json",
  });
  const data = await fetchJson(`${IA_API}?${params}`, timeoutMs);
  const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];
  return docs.map(d => ({
    title: cleanText(d.title || d.identifier || "Internet Archive record", 180),
    description: cleanText(d.description, 500),
    type: "Digital library record",
    publisher: "Internet Archive",
    url: d.identifier ? `https://archive.org/details/${encodeURIComponent(d.identifier)}` : "https://archive.org/",
  }));
}

// Shared source discovery. Versiah calls this directly when a question
// genuinely needs historical/cultural context; it does not run a second
// LLM synthesis, so Scripture and external evidence remain separate.

function stripMarkup(value, max = 1200) {
  return cleanText(String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'"), max);
}

function reconstructOpenAlexAbstract(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== "object") return "";
  const words = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) {
      if (Number.isInteger(position) && position >= 0 && position < 20000) {
        words.push([position, word]);
      }
    }
  }
  words.sort((a, b) => a[0] - b[0]);
  return stripMarkup(words.map(item => item[1]).join(" "), 1600);
}

// OpenAlex provides a free scholarly works index for basic API use.
// Records are scholarly metadata leads, not proof that an item is peer reviewed.
async function openAlexSearch(q, timeoutMs = REQUEST_TIMEOUT_MS) {
  const params = new URLSearchParams({
    search: q,
    "per-page": "5",
    select: "id,doi,title,publication_year,cited_by_count,primary_location,authorships,abstract_inverted_index,type",
  });
  const data = await fetchJson("https://api.openalex.org/works?" + params, timeoutMs);
  const works = Array.isArray(data?.results) ? data.results : [];
  return works.map(work => {
    const authors = Array.isArray(work.authorships)
      ? work.authorships.slice(0, 4).map(item => item?.author?.display_name).filter(Boolean).join(", ")
      : "";
    const publisher = work.primary_location?.source?.display_name || "OpenAlex scholarly index";
    const year = Number.isInteger(work.publication_year) ? work.publication_year : null;
    const abstract = reconstructOpenAlexAbstract(work.abstract_inverted_index);
    const doiUrl = typeof work.doi === "string" && /^https:\/\/doi\.org\//i.test(work.doi)
      ? work.doi
      : "";
    return {
      title: cleanText(work.title || "Untitled scholarly work", 180),
      description: abstract || [authors, year, "Abstract not available in this metadata record."].filter(Boolean).join(" · "),
      type: "Scholarly work metadata",
      publisher,
      authors,
      year,
      url: doiUrl || (work.id && /^https:\/\/openalex\.org\//i.test(work.id) ? work.id : ""),
      citedByCount: Number.isFinite(work.cited_by_count) ? work.cited_by_count : null,
    };
  }).filter(work => work.url);
}

// Crossref metadata is deposited by publishers and trusted sources. Abstract
// availability varies and some abstracts remain copyright-protected.
async function crossrefSearch(q, timeoutMs = REQUEST_TIMEOUT_MS) {
  const params = new URLSearchParams({
    "query.bibliographic": q,
    rows: "5",
    select: "DOI,title,author,created,published,published-print,published-online,publisher,container-title,URL,abstract,type",
  });
  const data = await fetchJson("https://api.crossref.org/works?" + params, timeoutMs);
  const items = Array.isArray(data?.message?.items) ? data.message.items : [];
  return items.map(item => {
    const title = Array.isArray(item.title) ? item.title[0] : item.title;
    const authors = Array.isArray(item.author)
      ? item.author.slice(0, 4).map(author => [author.given, author.family].filter(Boolean).join(" ")).filter(Boolean).join(", ")
      : "";
    const dateParts = item.published?.["date-parts"]?.[0] ||
      item["published-print"]?.["date-parts"]?.[0] ||
      item["published-online"]?.["date-parts"]?.[0] ||
      item.created?.["date-parts"]?.[0] || [];
    const year = Number.isInteger(dateParts[0]) ? dateParts[0] : null;
    const abstract = stripMarkup(item.abstract || "", 1600);
    const doi = String(item.DOI || "").trim();
    return {
      title: cleanText(title || "Untitled publication", 180),
      description: abstract || [authors, year, "Abstract not supplied by the metadata depositor."].filter(Boolean).join(" · "),
      type: "Scholarly publication metadata",
      publisher: cleanText(item.publisher || (Array.isArray(item["container-title"]) ? item["container-title"][0] : ""), 140) || "Crossref",
      authors,
      year,
      url: /^10\.\d{4,9}\//.test(doi) ? "https://doi.org/" + encodeURIComponent(doi) : (item.URL || ""),
      citedByCount: null,
    };
  }).filter(work => /^https?:\/\//i.test(work.url || ""));
}

function searchCuratedLibrary(query, limit = 3) {
  const stopWords = new Set([
    "a","an","and","are","as","at","be","can","could","did","do","does","for",
    "from","how","i","in","is","it","me","of","on","or","the","their","them",
    "this","to","was","were","what","when","where","which","who","why","with",
    "would","tell","explain","please","about","like","should","has","have"
  ]);
  const normalize = value => String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const terms = [...new Set(normalize(query).split(/[^a-z0-9]+/).filter(term => term.length > 1 && !stopWords.has(term)))];
  if (!terms.length) return [];

  const matches = PULPITPEDIA.map(item => {
    const title = normalize(item.title);
    const category = normalize(item.cat);
    const status = normalize(item.status);
    const summary = normalize(item.summary);
    const body = normalize(item.body);
    const refs = normalize(Array.isArray(item.refs) ? item.refs.join(" ") : "");
    let score = 0;
    let matched = 0;

    for (const term of terms) {
      let termScore = 0;
      if (title.includes(term)) termScore = 6;
      else if (category.includes(term) || status.includes(term)) termScore = 3;
      else if (summary.includes(term)) termScore = 2;
      else if (body.includes(term) || refs.includes(term)) termScore = 1;
      if (termScore) {
        score += termScore;
        matched++;
      }
    }
    if (!score) return null;
    const sourceNames = Array.isArray(item.sources)
      ? item.sources.map(source => source && source[0]).filter(Boolean).join("; ")
      : "";
    return {
      score,
      matched,
      title: item.title,
      description: [
        "Editorial status: " + (item.status || "Curated reference"),
        item.summary || "",
        item.body || "",
        Array.isArray(item.refs) && item.refs.length ? "Reference texts: " + item.refs.join("; ") : "",
        sourceNames ? "Listed references: " + sourceNames : "",
      ].filter(Boolean).join("\n\n"),
      type: "Curated Pulpitpedia entry",
      publisher: "The Pulpit — Pulpitpedia",
      authors: "",
      year: null,
      url: "https://the-pulpit.netlify.app/?pedia=" + encodeURIComponent(item.id),
      entryId: item.id,
    };
  }).filter(Boolean);

  matches.sort((a,b) => b.score - a.score || b.matched - a.matched || a.title.localeCompare(b.title));
  return matches.slice(0, Math.max(1, Math.min(Number(limit) || 3, 3))).map(({score,matched,...source}) => source);
}

async function discoverSources(query, limit = 10, timeoutMs = REQUEST_TIMEOUT_MS) {
  const q = cleanText(query, 160);
  if (!q) return [];
  const settled = await Promise.allSettled([
    openAlexSearch(q, timeoutMs),
    crossrefSearch(q, timeoutMs),
    locSearch(q, timeoutMs),
    archiveSearch(q, timeoutMs),
    wikipediaSearch(q, timeoutMs),
  ]);
  const groups = settled.map(result => result.status === "fulfilled" ? result.value : []);
  const max = Math.max(1, Math.min(Number(limit) || 10, 10));
  const curated = searchCuratedLibrary(q, Math.min(3, max));
  const remoteLimit = curated.length ? Math.max(2, max - curated.length) : max;
  const seen = new Set();
  const selected = [];
  const caps = [3, 3, 2, 1, 1];
  // Interleave different catalogues instead of letting one large index crowd
  // out every other source. Scholarly metadata leads; archives and encyclopedic
  // material provide separate discovery paths, not interchangeable authority.
  let round = 0;
  while (selected.length < remoteLimit && groups.some((group, index) => group[round] && round < caps[index])) {
    for (let index = 0; index < groups.length && selected.length < remoteLimit; index++) {
      const source = groups[index][round];
      if (!source || round >= caps[index]) continue;
      const url = String(source.url || "");
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      selected.push(source);
    }
    round++;
  }
  for (const source of curated) {
    if (selected.length >= max) break;
    if (source.url && seen.has(source.url)) continue;
    if (source.url) seen.add(source.url);
    selected.push(source);
  }
  return selected;
}

async function synthesize(query, sources) {
  if (!sources.length) return null;
  const evidence = sources.map((s, i) => `[${i + 1}] ${s.title}\nPublisher: ${s.publisher}\nType: ${s.type}\nAuthors: ${s.authors || "Not listed"}\nYear: ${s.year || "Not listed"}\nURL: ${s.url}\nRetrieved description/abstract: ${s.description}`).join("\n\n");
  const prompt = `You are the evidence editor for The Pulpit, a Christian research application.\n\nTopic: ${query}\n\nUse ONLY the supplied source descriptions and abstracts. Do not invent facts, citations, dates, quotations, or biblical claims. Distinguish canonical Scripture from later Jewish/Christian literature, historical scholarship, folklore, medieval tradition, occult literature, and modern speculation. If the supplied evidence is insufficient, say so. Never call a later work a biblical book. Treat catalogue metadata as a discovery lead, not as proof that a work is peer reviewed or that the full text supports a claim. Distinguish publication date from the date of the historical event discussed. Return strict JSON with keys: summary (string), distinctions (array of strings), caution (string), sourceCitations (array of numeric source IDs from the supplied list). Every substantive historical claim in the summary must be supported by at least one source ID. Keep the summary concise and factual. Never add an ID that is not in the supplied list.\n\nSOURCES:\n${evidence}`;

  const candidates = [];
  const groqKey = process.env.GROQ_API_KEY;
  const openrouterKey = process.env.OPENROUTER_API_KEY;
  if (groqKey) {
    candidates.push({
      name: "Groq",
      endpoint: "https://api.groq.com/openai/v1/chat/completions",
      key: groqKey,
      model: process.env.PULPITPEDIA_GROQ_MODEL || "openai/gpt-oss-120b",
    });
  }
  if (openrouterKey) {
    candidates.push({
      name: "OpenRouter",
      endpoint: OPENROUTER_URL,
      key: openrouterKey,
      model: process.env.PULPITPEDIA_RESEARCH_MODEL || "openrouter/free",
    });
  }
  if (!candidates.length) return null;

  let lastError = null;
  for (const candidate of candidates) {
    try {
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${candidate.key}`,
      };
      if (candidate.name === "OpenRouter") {
        headers["HTTP-Referer"] = "https://the-pulpit.netlify.app";
        headers["X-Title"] = "The Pulpit — Pulpitpedia Research";
      }
      const res = await fetch(candidate.endpoint, {
        method: "POST",
        signal: AbortSignal.timeout(10000),
        headers,
        body: JSON.stringify({
          model: candidate.model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.1,
          max_tokens: 900,
          response_format: { type: "json_object" },
        }),
      });
      const raw = await res.text();
      if (!res.ok) throw new Error(`${candidate.name} returned HTTP ${res.status}`);
      let data;
      try { data = JSON.parse(raw); } catch { throw new Error("Research provider returned invalid JSON."); }
      const rawContent = data?.choices?.[0]?.message?.content;
      if (!rawContent) throw new Error("Research provider returned empty content.");

      let parsed;
      try { parsed = JSON.parse(rawContent); }
      catch {
        const match = String(rawContent).match(/\{[\s\S]*\}/);
        if (!match) throw new Error("Research provider returned invalid JSON content.");
        try { parsed = JSON.parse(match[0]); }
        catch { throw new Error("Research provider returned invalid JSON content."); }
      }
      if (!parsed || typeof parsed.summary !== "string") throw new Error("Research provider omitted the summary.");
      const citations = Array.isArray(parsed.sourceCitations) ? parsed.sourceCitations : [];
      if (!citations.length || !citations.every(id => Number.isInteger(id) && id >= 1 && id <= sources.length)) {
        throw new Error("Research provider returned invalid source citations.");
      }
      return {
        summary: cleanText(parsed.summary, 2200),
        distinctions: Array.isArray(parsed.distinctions)
          ? parsed.distinctions.filter(item => typeof item === "string").slice(0, 8).map(item => cleanText(item, 500))
          : [],
        caution: cleanText(parsed.caution, 700),
        sourceCitations: [...new Set(citations)],
        model: candidate.name + "/" + candidate.model,
      };
    } catch (error) {
      lastError = error;
      console.warn("[pedia-research] provider fallback", candidate.name);
    }
  }
  if (lastError) console.error("[pedia-research] synthesis unavailable after provider fallback");
  return null;
}

const run = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(204, {});
  if (event.httpMethod !== "GET") return respond(405, { error: "Method not allowed." });
  const denied = await protect(event, { cost: 1 });
  if (denied) return denied;
  const q = String(event.queryStringParameters?.q || "").trim().slice(0, 160);
  if (!q) return respond(400, { error: "A research topic is required." });

  try {
    const cached = researchCache.get(q.toLowerCase());
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return respond(200, cached.value);
    const sources = await discoverSources(q, 10);
    const answer = await synthesize(q, sources).catch(err => {
      console.error("[pedia-research] synthesis:", err.message);
      return null;
    });
    const value = {
      query: q,
      answer,
      sources,
      methodology: "External source discovery from OpenAlex and Crossref scholarly metadata, Library of Congress and Internet Archive catalogues, plus Wikipedia as a secondary discovery aid. Synthesis uses only retrieved abstracts/descriptions, records cited source IDs, and does not imply full-text review or peer review.",
    };
    if (researchCache.size >= 100) researchCache.delete(researchCache.keys().next().value);
    researchCache.set(q.toLowerCase(), { value, at: Date.now() });
    return respond(200, value);
  } catch (err) {
    console.error("[pedia-research] error:", err.message);
    return respond(502, { error: "Research sources are temporarily unavailable." });
  }
};

export {run, discoverSources, synthesize};
export default {run, discoverSources, synthesize};
