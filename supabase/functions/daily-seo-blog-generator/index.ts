import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { handler, AppError } from "../_shared/handler.ts";
import { GEMINI_MODELS, isReasoningModel, openAIModels, reasoningEffortFor } from "../_shared/ai-providers.ts";
import { callClaude, claudeKeyConfigured } from "../_shared/anthropic.ts";
import { draftTopic } from "./topic-draft.ts";
import { APP_LINKS, fixInternalLinks } from "./internal-links.ts";
import { BLOG_TAB_LINKS, fixLegacyLinks } from "../_shared/blogLinks.ts";
import { marked } from "npm:marked@14.1.3";

/**
 * Daily SEO/GEO blog generator.
 *
 * Triggered by pg_cron once per day. Each run:
 *   1. Pulls the next unused topic from `seo_blog_topics` (priority DESC).
 *   2. Asks Gemini 2.5 Pro for a 1000–1500 word SEO-optimised article
 *      with strict structure: H1, intro, 3–5 H2 sections, FAQ block,
 *      conclusion. Tone: mystical-but-modern, matching the Arcana brand.
 *   3. Asks Imagen 3 for a cover image (16:9, mystical illustration).
 *   4. Uploads the cover to Supabase storage (`blog-covers` bucket).
 *   5. Inserts a blog_posts row with the new content.
 *   6. Marks the topic as used.
 *   7. Pings IndexNow for fast Bing/Yandex/DuckDuckGo indexing.
 *
 * Auth: webhook-style. Caller must include the `CRON_SECRET` as a
 * shared secret in the Authorization header. The pg_cron job sends it.
 *
 * Manual override: an admin-published post (via BlogManager) doesn't
 * change anything here — the queue keeps marching through topics. If
 * an admin wants to skip a day, just don't worry about it — the queue
 * has 75+ topics so missing one is fine.
 */

// AI provider chain — quality-first to match the rest of the stack. The
// model ids come from _shared/ai-providers.ts (openAIModels() / GEMINI_MODELS)
// so this cron can never drift from the app. OpenAI primary; Gemini Flash is
// the cross-provider fallback when OpenAI is unavailable. This runs once per
// day, so a single 503 from one provider used to mean no blog post that day.
// With the fallback chain, that's no longer possible unless every provider
// is down at the same moment.
const OPENAI_MODELS = openAIModels();

// Imagen requires a paid tier. We use Pollinations.ai instead — free, no
// key, high quality, reasonably fast. Keeps the generator working on the
// free Gemini tier without any external account setup.
const POLLINATIONS_BASE = "https://image.pollinations.ai/prompt";
const SITE_URL = "https://tarotlife.app";
// IndexNow key is read from env so it isn't committed to the repo.
// The key file at /{key}.txt on the site must contain the same value.
const INDEXNOW_KEY = Deno.env.get("INDEXNOW_KEY") || "";
const INDEXNOW_KEY_FILE = INDEXNOW_KEY ? `${INDEXNOW_KEY}.txt` : "";

// ────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────

interface Topic {
  id: string;
  category: string;
  topic: string;
  brief: string;
  keyword: string;
  related_keywords: string[];
}

interface GeneratedArticleRaw {
  title: string;
  slug: string;
  excerpt: string;
  content_markdown: string;   // markdown body — converted to HTML server-side
  faqs: Array<{ q: string; a: string }>;
  tags: string[];
}

interface GeneratedArticle extends Omit<GeneratedArticleRaw, "content_markdown"> {
  contentHtml: string;
  /** provider/model that wrote the article, e.g. "anthropic/claude-opus-5-5" */
  servedBy: string;
  /** What the link pass changed: legacy hrefs moved to their pages, bare legacy paths removed, unknown links repointed. */
  linkFix: { rewritten: number; removed: number; repointed: number };
}

// ────────────────────────────────────────────────────────────────────
// Gemini Pro — article generation
// ────────────────────────────────────────────────────────────────────

const ARTICLE_SYSTEM = `You are a senior SEO content writer for Arcana, a mystical-but-modern tarot, astrology, dream, and self-knowledge app. Your job is to write SEO-optimised articles that rank in Google AND get cited by AI engines (ChatGPT, Perplexity, Gemini) when users ask about the topic.

VOICE: poetic precision over florid mysticism. Each sentence earns its place. Treat the reader as a smart adult who appreciates clarity. Never hedge with "some say" / "it is believed" — speak with grounded authority about what the tradition holds ("in tarot, the Ace of Pentacles stands for…"): authority about a tradition, never a promise about the reader's life.

CONTENT RULES (the owner's decision D34; they override everything else here):
- No health, money or legal promises. No advice on illness, diagnosis or treatment, pregnancy or fertility, mental-health conditions, self-harm, investments, gambling or legal questions. Dreams are read as symbols, never as symptoms. Where a topic touches distress (worry, grief, nightmares, sleeplessness), add one plain sentence that lasting or troubling symptoms are worth raising with a doctor.
- Tradition, not prophecy: never claim a reading predicts events with certainty, and never promise money, health or relationship results.
- Never mention suicide or self-harm, including card nicknames that do.
- No competitor apps or brands and no real living people.

STRUCTURE every article exactly as follows:
- H1: the topic, including the primary keyword naturally
- 1 paragraph intro (2–3 sentences): hook + what they'll learn
- 3–5 H2 sections, each with 1–2 paragraphs of substantive content. Use H3 sub-bullets where helpful.
- One H2 "Frequently Asked Questions" with 3–5 question/answer pairs. Each Q a real long-tail search question. Each A 1–2 sentences.
- 1 paragraph conclusion: integration, not summary. End with a soft CTA pointing to the relevant Arcana feature ("Try the AI Dream Interpreter on Arcana", "Run a Celtic Cross spread in the app", etc.).

LENGTH: 1000–1500 words total.

INTERNAL LINKS: include 1–3 inline markdown links to relevant Arcana features, with descriptive anchor text such as [a quick AI reading](/ai/quick). Never write a path as the link text or in the prose. Use ONLY these URLs, exactly as written:
${[...APP_LINKS, ...BLOG_TAB_LINKS].map(([path, what]) => `- ${path} (${what})`).join("\n")}

FORMAT YOUR RESPONSE EXACTLY AS THIS PLAIN-TEXT STRUCTURE.
Do NOT wrap it in JSON, markdown code blocks, or any other container.
Use real newlines (no \\n escapes). The delimiters must appear EXACTLY as written.

TITLE: <60–70 char title with primary keyword>
SLUG: <kebab-case-slug>
EXCERPT: <140–160 char meta description>
TAGS: tag1, tag2, tag3
---CONTENT---
# H1 (the post title again)

Intro paragraph here.

## First H2 section

Body. Use [internal links](/path) and **bold**.

## Second H2

More body.

## Frequently Asked Questions

### Real question one?

One- to two-sentence answer.

### Real question two?

Answer.

### Real question three?

Answer.

## Conclusion

Closing paragraph with a soft CTA pointing to the relevant Arcana feature.
---FAQS---
Q: Real question one?
A: Same answer as above, on one line.
Q: Real question two?
A: Same answer.
Q: Real question three?
A: Same answer.
---END---`;

async function callOpenAI(prompt: string, model: string, apiKey: string): Promise<string> {
  const reasoning = isReasoningModel(model);
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: ARTICLE_SYSTEM },
      { role: "user", content: prompt },
    ],
    // 1500-word article + delimiter overhead ~ 4K tokens of visible
    // output. Reasoning models also use part of the budget for internal
    // reasoning before producing visible text, so pad to 24K for gpt-5.
    max_completion_tokens: reasoning ? 24576 : 16384,
  };
  if (reasoning) {
    body.reasoning_effort = reasoningEffortFor(model);
  } else {
    body.temperature = 0.7;
  }
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`openai ${model} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text || typeof text !== "string") throw new Error(`openai ${model}: empty response`);
  return text;
}

async function callGemini(prompt: string, model: string, apiKey: string): Promise<string> {
  // Key in a header, never in the URL (URLs end up in logs).
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: ARTICLE_SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 16384 },
    }),
  });
  if (!res.ok) {
    throw new Error(`gemini ${model} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const data = await res.json();
  const parts: Array<{ text?: string; thought?: boolean }> = data?.candidates?.[0]?.content?.parts ?? [];
  const text = parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("");
  if (!text) throw new Error(`gemini ${model}: empty response`);
  return text;
}

/**
 * Claude first (the owner's key, _shared/anthropic.ts). An article is ~1,500
 * words plus FAQs; this is a once-a-day job, so it gets medium effort and a
 * long timeout. Returns { ok: false, reason } on any failure so the
 * OpenAI → Gemini chain below takes over.
 */
async function claudeArticle(
  prompt: string,
): Promise<{ ok: true; text: string; servedBy: string } | { ok: false; reason: string }> {
  const r = await callClaude({
    system: ARTICLE_SYSTEM,
    messages: [{ role: "user", content: prompt }],
    maxOutputTokens: 5000,
    effort: "medium",
    timeoutMs: 120_000,
  });
  return r.ok ? { ok: true, text: r.text, servedBy: `anthropic/${r.model}` } : { ok: false, reason: r.reason };
}

async function generateArticle(topic: Topic): Promise<GeneratedArticle> {
  const userPrompt = `Topic: ${topic.topic}
Category: ${topic.category}
Primary keyword: ${topic.keyword}
Related keywords (use as H2 themes): ${topic.related_keywords.join(", ")}

Brief from the editor:
${topic.brief}

Write the article now. Reply with the document only, in exactly the delimited format above (TITLE / SLUG / EXCERPT / TAGS lines, then ---CONTENT---, ---FAQS---, ---END---): no JSON, no code fences, no preamble.`;

  const openaiKey = Deno.env.get("OPENAI_API_KEY") || "";
  const geminiKey = Deno.env.get("GEMINI_API_KEY") || "";
  if (!claudeKeyConfigured() && !openaiKey && !geminiKey) {
    throw new AppError("AI_NOT_CONFIGURED", "No AI provider key set (ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY)", 503);
  }

  let completion = "";
  let servedBy = "";
  let lastErr = "no provider attempted";
  const first = await claudeArticle(userPrompt);
  if (first.ok) {
    completion = first.text;
    servedBy = first.servedBy;
  } else {
    lastErr = first.reason;
  }
  if (!completion && openaiKey) {
    for (const m of OPENAI_MODELS) {
      try {
        completion = await callOpenAI(userPrompt, m, openaiKey);
        servedBy = `openai/${m}`;
        break;
      } catch (e) {
        lastErr = String(e).slice(0, 300);
      }
    }
  }
  if (!completion && geminiKey) {
    for (const m of GEMINI_MODELS) {
      try {
        completion = await callGemini(userPrompt, m, geminiKey);
        servedBy = `gemini/${m}`;
        break;
      } catch (e) {
        lastErr = String(e).slice(0, 300);
      }
    }
  }
  if (!completion) {
    throw new AppError("ARTICLE_GEN_FAILED", `All providers failed. Last: ${lastErr}`, 502);
  }

  let parsed = parseDelimitedArticle(completion);

  // If any required field is missing on the first try, give the model
  // one more chance with a stricter, format-focused prompt that names
  // the specific fields it missed. The vast majority of "Article
  // missing required fields" Sentry events are caused by the model
  // wrapping the response in markdown or omitting the SLUG/EXCERPT
  // line — both fully recoverable with a targeted re-ask.
  const missingFields = ["title", "slug", "excerpt", "content_markdown"].filter(
    (f) => !parsed[f as keyof typeof parsed],
  );
  if (missingFields.length > 0) {
    console.warn(`[article-gen] retry — missing: ${missingFields.join(", ")}. First 400 chars: ${completion.slice(0, 400)}`);
    const retryPrompt = `${userPrompt}

⚠ STRICT FORMAT REMINDER ⚠
Your previous response was missing these required fields: ${missingFields.join(", ")}.

Re-emit the entire response in PLAIN TEXT (no JSON, no \`\`\` code fences, no markdown wrapping). The delimiters must appear EXACTLY as:

TITLE: …
SLUG: kebab-case-slug
EXCERPT: 140-160 chars
TAGS: a, b, c
---CONTENT---
…body markdown…
---FAQS---
Q: …
A: …
---END---

All four header lines (TITLE / SLUG / EXCERPT / TAGS) MUST appear before ---CONTENT---. Reply with the document only.`;

    let retryCompletion = "";
    let retryServedBy = "";
    let retryErr = "no provider attempted on retry";
    const retryFirst = await claudeArticle(retryPrompt);
    if (retryFirst.ok) {
      retryCompletion = retryFirst.text;
      retryServedBy = retryFirst.servedBy;
    } else {
      retryErr = retryFirst.reason;
    }
    if (!retryCompletion && openaiKey) {
      for (const m of OPENAI_MODELS) {
        try {
          retryCompletion = await callOpenAI(retryPrompt, m, openaiKey);
          retryServedBy = `openai/${m}`;
          break;
        } catch (e) {
          retryErr = String(e).slice(0, 300);
        }
      }
    }
    if (!retryCompletion && geminiKey) {
      for (const m of GEMINI_MODELS) {
        try {
          retryCompletion = await callGemini(retryPrompt, m, geminiKey);
          retryServedBy = `gemini/${m}`;
          break;
        } catch (e) {
          retryErr = String(e).slice(0, 300);
        }
      }
    }
    if (retryCompletion) {
      const retryParsed = parseDelimitedArticle(retryCompletion);
      // Only swap in the retry result if it parses cleanly — partial
      // retries that fix some fields but break others would be worse
      // than the original.
      if (retryParsed.title && retryParsed.slug && retryParsed.excerpt && retryParsed.content_markdown) {
        parsed = retryParsed;
        completion = retryCompletion;
        servedBy = retryServedBy;
        console.warn(`[article-gen] retry succeeded`);
      } else {
        console.warn(`[article-gen] retry still missing fields: ${JSON.stringify({ title: !!retryParsed.title, slug: !!retryParsed.slug, excerpt: !!retryParsed.excerpt, content: !!retryParsed.content_markdown })}`);
      }
    } else {
      console.warn(`[article-gen] retry call failed: ${retryErr}`);
    }
  }

  if (!parsed.title || !parsed.slug || !parsed.content_markdown || !parsed.excerpt) {
    console.warn(`[article-gen] missing fields after retry. First 400 chars: ${completion.slice(0, 400)}`);
    throw new AppError("ARTICLE_GEN_MISSING_FIELDS", "Article missing required fields", 502);
  }

  // Convert markdown body to HTML, then wrap in the blog-post article shell.
  // A legacy link gets its page and a bare legacy path printed in the prose
  // goes (_shared/blogLinks.ts); any other internal link to a page the app
  // does not have becomes /readings.
  const legacy = fixLegacyLinks(await marked.parse(parsed.content_markdown, { gfm: true, breaks: false }));
  const linked = fixInternalLinks(legacy.html);
  if (linked.rewritten.length) console.warn(`[article-gen] rewrote unknown internal links: ${linked.rewritten.join(", ")}`);
  const wrappedHtml = `<article class="blog-post">\n${linked.html}\n</article>`;

  return {
    title: parsed.title.slice(0, 100),
    slug: parsed.slug,
    excerpt: parsed.excerpt.slice(0, 200),
    contentHtml: wrappedHtml,
    faqs: parsed.faqs.slice(0, 6),
    tags: parsed.tags.slice(0, 5),
    servedBy,
    linkFix: { rewritten: legacy.rewritten, removed: legacy.removed, repointed: linked.rewritten.length },
  };
}

/**
 * Parse a delimited plain-text response into structured fields.
 * Format: TITLE: / SLUG: / EXCERPT: / TAGS: prefix lines, then
 * ---CONTENT--- ... ---FAQS--- ... ---END--- blocks.
 */
function parseDelimitedArticle(text: string): GeneratedArticleRaw {
  const titleMatch = text.match(/^TITLE:\s*(.+)$/m);
  const slugMatch = text.match(/^SLUG:\s*(.+)$/m);
  const excerptMatch = text.match(/^EXCERPT:\s*(.+)$/m);
  const tagsMatch = text.match(/^TAGS:\s*(.+)$/m);

  const contentMatch = text.match(/---CONTENT---\s*\n([\s\S]*?)\n\s*---FAQS---/);
  const faqsMatch = text.match(/---FAQS---\s*\n([\s\S]*?)\n\s*---END---/);

  const title = titleMatch?.[1]?.trim() ?? "";
  const slug = (slugMatch?.[1]?.trim() ?? "").replace(/[^a-z0-9-]/gi, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").toLowerCase();
  const excerpt = excerptMatch?.[1]?.trim() ?? "";
  const tags = (tagsMatch?.[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const content_markdown = contentMatch?.[1]?.trim() ?? "";

  const faqs: Array<{ q: string; a: string }> = [];
  if (faqsMatch) {
    const block = faqsMatch[1];
    const lines = block.split("\n");
    let currentQ = "";
    for (const line of lines) {
      const qMatch = line.match(/^Q:\s*(.+)$/);
      const aMatch = line.match(/^A:\s*(.+)$/);
      if (qMatch) currentQ = qMatch[1].trim();
      else if (aMatch && currentQ) {
        faqs.push({ q: currentQ, a: aMatch[1].trim() });
        currentQ = "";
      }
    }
  }

  return { title, slug, excerpt, tags, content_markdown, faqs };
}

// ────────────────────────────────────────────────────────────────────
// Imagen — cover image generation
// ────────────────────────────────────────────────────────────────────

const IMAGE_SYSTEM = `Generate a mystical illustration cover image for an Arcana blog article. Style: dark mystic aesthetic, deep purple and gold tones, ornate, dreamlike, painterly, cinematic lighting. Composition: centered subject, room for an overlay text title at top. NO text, NO words, NO letters in the image. Aspect ratio: 16:9 wide.`;

async function generateCoverImage(topic: Topic, _apiKey: string): Promise<Uint8Array | null> {
  // Pollinations.ai — free public image-generation API. Encodes the prompt
  // into the URL path; query params control size + model. Returns the raw
  // image bytes directly, no JSON wrapping.
  const subject = topic.topic;
  const prompt = `${IMAGE_SYSTEM} Subject: ${subject}. Keyword: ${topic.keyword}.`;
  const encoded = encodeURIComponent(prompt);
  // 1280x720 = 16:9 wide. `model=flux` is the highest-quality free tier.
  // `nologo=true` removes the small Pollinations watermark.
  const url = `${POLLINATIONS_BASE}/${encoded}?width=1280&height=720&model=flux&nologo=true&seed=${Math.floor(Math.random() * 1_000_000)}`;

  try {
    const res = await fetch(url, { method: "GET" });
    if (!res.ok) {
      console.warn(`[pollinations] failed status=${res.status}`);
      return null;
    }
    const buffer = await res.arrayBuffer();
    return new Uint8Array(buffer);
  } catch (e) {
    console.warn(`[pollinations] threw:`, e);
    return null;
  }
}

// ────────────────────────────────────────────────────────────────────
// IndexNow — instant Bing/Yandex/DuckDuckGo indexing
// ────────────────────────────────────────────────────────────────────

async function pingIndexNow(slug: string): Promise<void> {
  // No-op when the key isn't configured — avoids sending an empty-key
  // request that IndexNow would reject anyway.
  if (!INDEXNOW_KEY) return;
  const fullUrl = `${SITE_URL}/blog/${slug}`;
  try {
    const res = await fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        host: "tarotlife.app",
        key: INDEXNOW_KEY,
        keyLocation: `${SITE_URL}/${INDEXNOW_KEY_FILE}`,
        urlList: [fullUrl, `${SITE_URL}/blog`, `${SITE_URL}/sitemap.xml`],
      }),
    });
    if (!res.ok) {
      console.warn(`[indexnow] non-200 response: ${res.status}`);
    }
  } catch (e) {
    console.warn("[indexnow] ping failed:", e);
  }
}

// ────────────────────────────────────────────────────────────────────
// Main handler
// ────────────────────────────────────────────────────────────────────

interface RunBody {
  // Optional: explicitly pick a topic (debug/manual fire). Otherwise
  // pulls the next unused topic from the queue.
  topicId?: string;
  // Optional: write the article and return it WITHOUT publishing — no cover
  // image, no blog_posts row, the topic stays unused, no IndexNow ping. For
  // checking the AI chain (which provider answered) on production.
  dryRun?: boolean;
}

Deno.serve(handler<RunBody>({
  fn: "daily-seo-blog-generator",
  auth: "webhook",
  webhookSecretEnv: "CRON_SECRET",
  // ai:true wires the master AI kill-switch. As a webhook (no ctx.userId)
  // the per-user daily ceiling does not apply — this only adds the global
  // feature_flags.ai-enabled pause so AI spend can be stopped without a
  // deploy.
  ai: true,
  rateLimit: { max: 10, windowMs: 60_000 },
  run: async (ctx, body) => {
    // Provider key check happens inside generateArticle so the chain can
    // try OpenAI primary even if GEMINI_API_KEY is unset.

    // 1. Pick a topic — body override or queue-head.
    let topic: Topic | null = null;
    if (body?.topicId) {
      const { data, error } = await ctx.supabase
        .from("seo_blog_topics")
        .select("id, category, topic, brief, keyword, related_keywords")
        .eq("id", body.topicId)
        .maybeSingle();
      if (error || !data) throw new AppError("TOPIC_NOT_FOUND", "Topic not in queue", 404);
      topic = data as Topic;
    } else {
      const { data, error } = await ctx.supabase
        .from("seo_blog_topics")
        .select("id, category, topic, brief, keyword, related_keywords")
        .is("used_at", null)
        .order("priority", { ascending: false })
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (error) throw new AppError("TOPIC_FETCH_FAILED", error.message, 500);
      if (data) {
        topic = data as Topic;
      } else {
        // The curated queue is empty: draft one topic (Claude first) so the
        // blog keeps publishing. It ran dry silently twice before, the
        // second time for two months (2026-09-21 to 2026-11-22).
        const { data: rows } = await ctx.supabase.from("seo_blog_topics").select("keyword");
        const drafted = await draftTopic((rows ?? []).map((r) => String(r.keyword)));
        if (!drafted) {
          throw new AppError("QUEUE_EMPTY", "No unused topics in queue and drafting one failed — add more", 400);
        }
        if (body?.dryRun) {
          topic = { id: "draft (not saved: dry run)", ...drafted };
        } else {
          const { data: saved, error: saveErr } = await ctx.supabase
            .from("seo_blog_topics")
            .insert({ ...drafted, priority: 100 })
            .select("id, category, topic, brief, keyword, related_keywords")
            .single();
          if (saveErr || !saved) {
            throw new AppError("TOPIC_DRAFT_SAVE_FAILED", saveErr?.message ?? "drafted topic not saved", 500);
          }
          topic = saved as Topic;
        }
        ctx.log.warn("daily_seo.topic_drafted", { keyword: drafted.keyword, category: drafted.category });
      }
    }

    ctx.log.info("daily_seo.topic_picked", { topicId: topic.id, keyword: topic.keyword });

    // Say so in the logs while there is still time to add curated topics.
    const { count: unused } = await ctx.supabase
      .from("seo_blog_topics")
      .select("id", { count: "exact", head: true })
      .is("used_at", null);
    if (typeof unused === "number" && unused <= 7) {
      ctx.log.warn("daily_seo.queue_low", { unused, note: "add curated topics; an empty queue drafts its own" });
    }

    // 2. Generate the article: Claude first, then OpenAI, then Gemini.
    const article = await generateArticle(topic);
    ctx.log.info("daily_seo.article_generated", {
      slug: article.slug,
      titleLen: article.title.length,
      contentLen: article.contentHtml?.length ?? 0,
      servedBy: article.servedBy,
    });
    ctx.log.info("daily_seo.links_fixed", { slug: article.slug, ...article.linkFix });

    if (body?.dryRun) {
      // Nothing is written: no cover, no post, the topic stays in the queue.
      return {
        dryRun: true,
        servedBy: article.servedBy,
        topic: { id: topic.id, keyword: topic.keyword },
        article: {
          title: article.title,
          slug: article.slug,
          excerpt: article.excerpt,
          contentLen: article.contentHtml.length,
          faqs_count: article.faqs?.length ?? 0,
          tags: article.tags,
        },
      };
    }

    // 3. Generate cover image via Imagen (non-fatal on failure).
    // Re-read the key here — it's declared inside generateArticle() above
    // for the article-gen path, but the run scope doesn't inherit it.
    const geminiKey = Deno.env.get("GEMINI_API_KEY") || "";
    const imageBytes = await generateCoverImage(topic, geminiKey);
    let coverUrl: string | null = null;
    if (imageBytes) {
      const filename = `${article.slug}-${Date.now()}.png`;
      const { error: uploadErr } = await ctx.supabase.storage
        .from("blog-covers")
        .upload(filename, imageBytes, {
          contentType: "image/png",
          upsert: false,
        });
      if (uploadErr) {
        ctx.log.warn("daily_seo.cover_upload_failed", { err: uploadErr.message });
      } else {
        const { data: pub } = ctx.supabase.storage.from("blog-covers").getPublicUrl(filename);
        coverUrl = pub?.publicUrl ?? null;
        ctx.log.info("daily_seo.cover_uploaded", { coverUrl });
      }
    } else {
      ctx.log.warn("daily_seo.cover_skipped", { reason: "imagen returned no image" });
    }

    // 4. Insert blog post (or update if slug already exists).
    const finalTags = (article.tags?.length ? article.tags : [topic.category, "tarot", "spirituality"])
      .map((t) => t.toLowerCase().slice(0, 30));

    const { data: post, error: insertErr } = await ctx.supabase
      .from("blog_posts")
      .upsert(
        {
          slug: article.slug,
          title: article.title,
          excerpt: article.excerpt,
          content: article.contentHtml,
          cover_image: coverUrl,
          author: "Arcana",
          tags: finalTags,
          published: true,
          published_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "slug" },
      )
      .select()
      .single();

    if (insertErr) {
      ctx.log.error("daily_seo.post_insert_failed", { err: insertErr.message });
      throw new AppError("POST_INSERT_FAILED", insertErr.message, 500);
    }

    // 5. Mark topic as used.
    await ctx.supabase
      .from("seo_blog_topics")
      .update({ used_at: new Date().toISOString(), post_id: post.id })
      .eq("id", topic.id);

    // 6. Ping IndexNow (non-blocking on failure).
    pingIndexNow(article.slug).catch((e) =>
      ctx.log.warn("daily_seo.indexnow_failed", { err: String(e) }),
    );

    ctx.log.info("daily_seo.published", { postId: post.id, slug: article.slug });

    return {
      post: {
        id: post.id,
        slug: article.slug,
        title: article.title,
        url: `${SITE_URL}/blog/${article.slug}`,
        cover_image: coverUrl,
      },
      topic: { id: topic.id, keyword: topic.keyword },
      faqs_count: article.faqs?.length ?? 0,
    };
  },
}));
