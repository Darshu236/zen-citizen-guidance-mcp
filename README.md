# Zen Citizen Guidance MCP Server

Remote MCP server (HTTP) for research-only data collection with strict JSON output.

## Endpoints

- `POST /mcp`: MCP transport endpoint for ChatGPT connector
- `GET /health`: health check endpoint

## Tool

- `collect_zen_citizen_data`
  - Collects external data from allowed source categories only.
  - Returns strict JSON:
    - `query`
    - `results[]` with `source_type`, `source_name`, `source_url`, `extracted_text`, `timestamp`
    - `notes`

## Source Types Used

- `government`: DuckDuckGo results filtered to `.gov` / `.mil`
- `reddit`: Reddit search API (`/search.json`)
- `youtube`: YouTube feed search (`videos.xml`)
- `news`: Google News RSS
- `documentation`: DuckDuckGo with documentation-oriented filters

## Local Run

```bash
npm install
npm start
```

The server listens on `PORT` (default `3000`).

## Deploy And Get MCP URL (Render)

1. Push this folder to a GitHub repo.
2. In Render, create a new `Web Service` from that repo.
3. Build command: `npm install`
4. Start command: `npm start`
5. Environment variable: `NODE_VERSION=20`
6. Deploy.

Your MCP URL will be:

```text
https://<your-render-service>.onrender.com/mcp
```

Health URL:

```text
https://<your-render-service>.onrender.com/health
```

## Add To ChatGPT

In ChatGPT `Apps` -> `Create app`:

- `Name`: `Zen Citizen Guidance`
- `Description`: `Collects verifiable real-world data into strict JSON`
- `MCP Server URL`: `https://<your-render-service>.onrender.com/mcp`
- `Authentication`: `None` (unless you add OAuth yourself)

Then save and test connector.
