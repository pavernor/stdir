# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in ST-DIR (for example, path traversal in the local asset server, command injection in media/font helpers, or unsafe HTML/SVG handling), please **do not** open a public issue.

Instead, report it privately via GitHub Security Advisories on this repository or email `alvnvincent30@gmail.com` with:

- A clear description of the vulnerability and potential impact
- Minimal reproduction steps or proof-of-concept
- Affected file(s) and commit hash

## Scope & Credential Handling

- **Figma Personal Access Tokens (`FIGMA_TOKEN` / `figma_api.key`):** Token files (`*.key`, `*.env`) are ignored by `.gitignore` and never printed to stdout/stderr by `src/figma/figma-api.ts`.
- **Local static servers (`src/figma/serve.ts`, `src/figma/measure.ts`):** Bound strictly to localhost/loopback development workflows with normalized path-traversal guards.
- **Playwright probing:** Probing untrusted URLs executes third-party web pages in headless Chromium; run probes in an isolated environment if auditing untrusted hosts.
