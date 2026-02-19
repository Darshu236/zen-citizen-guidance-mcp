#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { XMLParser } from "fast-xml-parser";
import * as z from "zod/v4";

const USER_AGENT = "zen-citizen-mcp/1.0 (+https://chat.openai.com)";
const REQUEST_TIMEOUT_MS = 12000;

const resultSchema = z.object({
  source_type: z.enum(["government", "reddit", "youtube", "news", "documentation"]),
  source_name: z.string(),
  source_url: z.string(),
  extracted_text: z.string(),
  timestamp: z.string().nullable(),
});

const outputSchema = {
  query: z.string(),
  results: z.array(resultSchema),
  notes: z.string(),
};

function createServer() {
  const server = new McpServer({
    name: "zen-citizen-guidance-mcp",
    version: "1.0.0",
  });

  server.registerTool(
    "collect_zen_citizen_data",
    {
      description:
        "Collect and structure real-world data from external sources only. Returns strict JSON with source traceability.",
      inputSchema: {
        user_query: z.string().min(3).describe("Exact query to research"),
        max_results: z.number().int().min(1).max(20).default(8),
        include_reddit: z.boolean().default(true),
        include_news: z.boolean().default(true),
        include_government: z.boolean().default(true),
        include_documentation: z.boolean().default(true),
        include_youtube: z.boolean().default(true),
      },
      outputSchema,
    },
    async ({
      user_query,
      max_results = 8,
      include_reddit = true,
      include_news = true,
      include_government = true,
      include_documentation = true,
      include_youtube = true,
    }) => {
      const seen = new Set();
      const results = [];
      const notes = [];

      const add = (item) => {
        const key = `${item.source_url}::${item.extracted_text}`;
        if (seen.has(key)) return;
        seen.add(key);
        results.push(item);
      };

      if (include_reddit) {
        try {
          const reddit = await collectReddit(user_query);
          reddit.forEach(add);
        } catch (err) {
          notes.push(`Reddit collection failed: ${toMessage(err)}`);
        }
      }

      if (include_news) {
        try {
          const news = await collectGoogleNewsRss(user_query);
          news.forEach(add);
        } catch (err) {
          notes.push(`News collection failed: ${toMessage(err)}`);
        }
      }

      if (include_government) {
        try {
          const gov = await collectDuckDuckGoSite(user_query, "site:.gov OR site:.mil", "government");
          gov.forEach(add);
        } catch (err) {
          notes.push(`Government collection failed: ${toMessage(err)}`);
        }
      }

      if (include_documentation) {
        try {
          const docs = await collectDuckDuckGoSite(
            `${user_query} official documentation`,
            "site:docs.* OR site:developer.* OR site:readthedocs.io",
            "documentation",
          );
          docs.forEach(add);
        } catch (err) {
          notes.push(`Documentation collection failed: ${toMessage(err)}`);
        }
      }

      if (include_youtube) {
        try {
          const youtube = await collectYoutubeRss(user_query);
          youtube.forEach(add);
        } catch (err) {
          notes.push(`YouTube collection failed: ${toMessage(err)}`);
        }
      }

      const capped = results.slice(0, max_results);
      const payload = {
        query: user_query,
        results: capped,
        notes:
          capped.length > 0
            ? notes.join(" | ") || ""
            : notes.join(" | ") || "No reliable data found from allowed sources for this query.",
      };

      return {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
      };
    },
  );

  return server;
}

async function collectReddit(query) {
  const url = `https://www.reddit.com/search.json?q=${encodeURIComponent(query)}&sort=relevance&t=year&limit=5`;
  const json = await fetchJson(url);
  const posts = json?.data?.children || [];

  return posts
    .map((p) => p?.data)
    .filter(Boolean)
    .map((p) => {
      const body = [p.title, p.selftext].filter(Boolean).join(". ").trim();
      return {
        source_type: "reddit",
        source_name: "Reddit",
        source_url: `https://www.reddit.com${p.permalink}`,
        extracted_text: cleanText(body, 520),
        timestamp: p.created_utc ? new Date(p.created_utc * 1000).toISOString().slice(0, 10) : null,
      };
    })
    .filter((x) => x.extracted_text.length > 0);
}

async function collectGoogleNewsRss(query) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const xml = await fetchText(url);
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });
  const parsed = parser.parse(xml);
  const items = parsed?.rss?.channel?.item || [];
  const list = Array.isArray(items) ? items : [items];

  return list.slice(0, 5).map((item) => ({
    source_type: "news",
    source_name: "Google News (RSS)",
    source_url: item.link,
    extracted_text: cleanText(item.title || item.description || "", 520),
    timestamp: item.pubDate ? new Date(item.pubDate).toISOString().slice(0, 10) : null,
  }));
}

async function collectDuckDuckGoSite(query, siteFilter, sourceType) {
  const combined = `${query} ${siteFilter}`;
  const url = `https://duckduckgo.com/html/?q=${encodeURIComponent(combined)}`;
  const html = await fetchText(url);

  const links = Array.from(html.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gim));
  const out = [];

  for (const m of links.slice(0, 5)) {
    const href = decodeHtml(m[1]);
    const title = cleanText(decodeHtml(stripTags(m[2])), 300);
    if (!href || !title) continue;
    out.push({
      source_type: sourceType,
      source_name: "DuckDuckGo",
      source_url: href,
      extracted_text: title,
      timestamp: null,
    });
  }

  return out;
}

async function collectYoutubeRss(query) {
  const url = `https://www.youtube.com/feeds/videos.xml?search_query=${encodeURIComponent(query)}`;
  const xml = await fetchText(url);
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });
  const parsed = parser.parse(xml);
  const entries = parsed?.feed?.entry || [];
  const list = Array.isArray(entries) ? entries : [entries];

  return list.slice(0, 5).map((entry) => ({
    source_type: "youtube",
    source_name: "YouTube",
    source_url: entry.link?.href || "",
    extracted_text: cleanText(entry.title || "", 520),
    timestamp: entry.published ? new Date(entry.published).toISOString().slice(0, 10) : null,
  })).filter((x) => x.source_url);
}

function cleanText(text, maxLen) {
  const normalized = (text || "").replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 3)}...`;
}

function stripTags(html) {
  return html.replace(/<[^>]+>/g, " ");
}

function decodeHtml(input) {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function toMessage(err) {
  if (err instanceof Error) return err.message;
  return String(err);
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: {
      "user-agent": USER_AGENT,
      accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }

  return await response.text();
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: {
      "user-agent": USER_AGENT,
      accept: "application/json",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }

  return await response.json();
}

async function main() {
  const app = createMcpExpressApp();
  const port = Number(process.env.PORT || process.env.MCP_PORT || 3000);

  app.get("/health", (_req, res) => {
    res.status(200).json({ ok: true, service: "zen-citizen-guidance-mcp" });
  });

  app.post("/mcp", async (req, res) => {
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on("close", () => {
        transport.close();
        server.close();
      });
    } catch (err) {
      console.error("Error handling MCP request:", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
      try {
        await transport.close();
        await server.close();
      } catch {
        // swallow cleanup errors
      }
    }
  });

  app.get("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });
  });

  app.delete("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });
  });

  app.listen(port, (error) => {
    if (error) {
      console.error("Failed to start server:", error);
      process.exit(1);
    }
    console.log(`Zen Citizen MCP HTTP server listening on port ${port}`);
  });
}

main().catch((err) => {
  console.error("Server error:", err);
  process.exit(1);
});
