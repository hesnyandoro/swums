# Contributing

Updated from the Phase 1 build plan, Section 3 (17 December 2026). Agents commit and push feature branches and open pull requests. Bonface reviews and merges into `main`.

## Branches

- Start from `main`.
- One branch per numbered item: `feat/<id>-<short-slug>`, for example `feat/B1.01-repo-setup` or `feat/F2.1-ui-library`.
- Push that branch. Open a pull request targeting `main`.
- Never push directly to `main`. Never merge the pull request. Bonface reviews and merges.
- CI runs on every pull request into `main` and on pushes to `main` and `feat/**`.
- Deploy workflows are separate and do not run on pull requests. `deploy-test.yml` runs when `main` updates and skips cleanly until Cloudflare and Neon settings exist. `deploy-production.yml` is manual. See [docs/environments.md](docs/environments.md).

`pnpm check:branch` enforces the name. On a pull request it reads `GITHUB_HEAD_REF` first, so GitHub's merge ref (`123/merge`) is not what gets checked.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/). Types: `feat`, `fix`, `chore`, `test`, `docs`, `refactor`. Scope is the module or app (`payments`, `ledger`, `reader`, `portal`, `admin`, `contract`, `repo`).

Subject: 72 characters or less. Body: the item id, an `Invariants:` line, and a `Tests:` line. Frontend items add a `Figma:` line with frame links.

The template is [`.gitmessage`](.gitmessage). Use it with:

```sh
git config commit.template .gitmessage
```

```
feat(payments): ingest Paybill callbacks in one transaction

B1.13: queue consumer locks the account, inserts Payment
idempotently, posts the ledger entry and allocates in one
transaction, then enqueues the receipt SMS.

Invariants: INV-01, INV-03
Tests: §11 (6), retry and duplicate TransID cases
```

## Secrets

This GitHub repository is public. Do not commit tokens, keys, passwords, connection strings with credentials, Cloudflare account ids, real Hyperdrive ids, or resident data. Placeholders in `wrangler.toml` and `queue-policy.json` stay obvious placeholders. Worker secrets go in `wrangler secret put` or GitHub Actions secrets later, never in git.

## Invariants

`tests/invariants.md` lists `INV-01` through `INV-21`. When an item implements an invariant, mark that row `implemented` and tag at least one test with the id (the test name or a comment). `pnpm check:invariants` fails if an implemented id has no tag, or if a test mentions an id that is not in the catalog.

## Local verification

`pnpm check` before opening the pull request. See [README.md](README.md).
