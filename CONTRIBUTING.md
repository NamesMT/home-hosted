# Contributing

Node 24 and pnpm.

```bash
pnpm install
pnpm dev            # panel :6600 + stock UI dev server :6601, state in .dev-state/ (account default / dev)
pnpm run cli status # any CLI command against .dev-state/, never your real ~/.home-hosted
pnpm run check:fast # while working: lint/types (cached) + only the tests your changes reach
pnpm run check      # before pushing: lint, types, doc links and the full suite with coverage
```

The code layout and the rules for changing it: [AGENTS.md](./AGENTS.md). User docs live in
[`docs/`](./docs); a user-visible change updates them in the same commit.
