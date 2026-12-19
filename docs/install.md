# Install

Every channel ships the same zero-dependency CLI (Node 22+; Deno and Bun work too).

## Try it now, nothing installed

```sh
npx @clmrb/llm-registry check
```

`pnpm dlx @clmrb/llm-registry check` and `bunx @clmrb/llm-registry check` work too.

## In a project

Pinned, so CI and teammates run the same version:

```sh
pnpm add -D --save-exact @clmrb/llm-registry   # or npm install -D / bun add -d
pnpm exec llm-registry check
```

## On your machine

A global `llm-registry` command (one self-contained file, checksum-verified,
installed to `~/.local/bin`):

```sh
curl -fsSL https://raw.githubusercontent.com/clmrb/llm-registry/main/install.sh | sh
```

- `LLM_REGISTRY_INSTALL_DIR` changes the destination.
- `LLM_REGISTRY_VERSION=<tag>` pins a [release](https://github.com/clmrb/llm-registry/releases).
- The script refuses a file that does not match the release `SHA256SUMS`.

## Manual download

Take `llm-registry.mjs` from a [release](https://github.com/clmrb/llm-registry/releases)
and run `node llm-registry.mjs check`. To verify it was built by this repository's
`Release` workflow:

```sh
gh attestation verify llm-registry.mjs --repo clmrb/llm-registry
```

## Deno, from JSR

```sh
deno run --allow-read --allow-write jsr:@clmrb/llm-registry check
```

JSR from Node: `pnpm add -D jsr:@clmrb/llm-registry` (pnpm 10.9+) gives the
TypeScript API; the npm package is the one that provides the `llm-registry`
command. Deno skips versions published less than 24 hours ago by default
(`minimumDependencyAge`).

## Provenance

Every release is published to npm, JSR and GitHub releases by this repository's
`Release` workflow, without any stored token (OIDC trusted publishing), with a
provenance attestation: `npm audit signatures` checks the npm one; JSR shows it
on the package page.

## Without a registry

Vendor the `src/` directory into your repository, or clone this repository and
call `node /path/to/llm-registry/src/llm-registry.ts` (Node 23.6+ runs the
TypeScript as is; Node 22 needs `NODE_OPTIONS=--experimental-strip-types`).
Node does not strip types under `node_modules`, which is why the npm package
ships compiled JavaScript.
