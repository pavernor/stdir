# Contributing to ST-DIR

Thank you for your interest in contributing to **ST-DIR**!

## Development Setup

```bash
npm ci
npm --prefix playground install
npm --prefix playground-r3f install
npx playwright install chromium
```

## Verification Before Opening a Pull Request

Every pull request must pass the full CI gate locally:

```bash
npm run typecheck
npm test
cargo test --manifest-path crates/stdir-cli/Cargo.toml
```

## Guidelines

- **No domain hardcoding:** Never add URL/domain-specific branches (`if (url.includes(...))`). All probe, DSL, compiler, and Figma converter fixes must be general-purpose and derived from measured DOM/CSS/layout invariants.
- **No third-party assets in Git:** Do not commit commercial fonts, scraped screenshots, videos, 3D models, or browser profiles from live websites. Add minimal self-authored synthetic fixtures under `fixtures/` or `playground-r3f/public/` instead.
- **No secrets:** Never commit API tokens, `.env` files, or `.key` files (`figma_api.key` and `*.key` are gitignored).
- **Regression tests:** Pair every bug fix with a deterministic unit or Chromium fixture test covering the failure mode.

## Licensing

By submitting a contribution, you agree that your work will be licensed under the **Apache License 2.0** (see [`LICENSE`](LICENSE)).
