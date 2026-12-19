# CI

Run the sync check on every push and pull request — a stale generated gateway or
harness config then fails the build instead of drifting silently:

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 24
      # With @clmrb/llm-registry in devDependencies (vendored copy: node src/llm-registry.ts check).
      - run: corepack enable && pnpm install --frozen-lockfile
      - run: pnpm exec llm-registry --registry registry.toml check
```

The `check` step regenerates every target in memory and compares it with the
file on disk (or the marked block when `block = true`), exiting `1` whenever
one is missing or stale.
