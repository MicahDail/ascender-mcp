# ascender-mcp

An unofficial, read-only [Model Context Protocol](https://modelcontextprotocol.io) server for the Ascender Parent Portal (the parent view of a district's Ascender student information system).

> **Unofficial private API.** Ascender has no public API for parents. This server signs in like the web portal does and reads the private pages and AJAX endpoints the web app uses. These can change at any time, which can break the server. Use it only with your own account and keep request volume modest.

**Full documentation: [`server/README.md`](server/README.md)** covers setup with npx for Claude Desktop, Claude Code, OpenCode, Cursor and Streamable HTTP, every configuration variable, every tool, how sign-in and student selection work, caveats, troubleshooting and security.

- API map: [`docs/API-MAP.md`](docs/API-MAP.md)
- OpenAPI description: [`docs/openapi.yaml`](docs/openapi.yaml)
- Changelog: [`CHANGELOG.md`](CHANGELOG.md)
- License: MIT ([`server/LICENSE`](server/LICENSE))

## Quick start

`ASCENDER_PORTAL_URL` is your district's Parent Portal login link, copied from the district's website. It is needed because Ascender serves districts from numbered hosts (`portals10`, `portals20`, and so on), and the link carries both the host and the district id (`?distid=`). Without the district, the portal will not log you in. See "Find your district" in the full documentation.

```bash
ASCENDER_USERNAME=your-username ASCENDER_PASSWORD=... ASCENDER_PORTAL_URL="https://portals10.ascendertx.com/ParentPortal/login?distid=XXXXXX" npx -y ascender-mcp
```

From this source tree: `cd server && npm ci && npm run build`, then `node dist/index.js`. Credentials are read from environment variables or a local `.env` file, never hardcoded. The optional HTTP transport listens on `http://127.0.0.1:3335/mcp`.
