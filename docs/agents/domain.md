# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

This is a **multi-context** repo: one context per package / app. The root `GLOSSARY-MAP.md` points at one
`GLOSSARY.md` per context.

## Before exploring, read these

- **`GLOSSARY-MAP.md`** at the repo root: read each context `GLOSSARY.md` relevant to the topic.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in.
- **`<context>/docs/adr/`**: context-scoped decisions, e.g. `packages/element/docs/adr/`.

Contexts:

| Context                   | Path                             |
| ------------------------- | -------------------------------- |
| core editor library       | `packages/excalidraw/`           |
| elements & scene logic    | `packages/element/`              |
| shared constants/helpers  | `packages/common/`               |
| geometry & math           | `packages/math/`                 |
| import/export & utilities | `packages/utils/`                |
| hosted web application    | `excalidraw-app/`                |
| fractional indexing       | `packages/fractional-indexing/`  |
| laser pointer geometry    | `packages/laser-pointer/`        |

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

```
/
├── GLOSSARY-MAP.md                    ← context index
├── docs/
│   ├── adr/                           ← system-wide decisions
│   └── agents/                        ← this setup
├── packages/
│   ├── element/
│   │   ├── GLOSSARY.md
│   │   └── docs/adr/                  ← context-specific decisions
│   ├── excalidraw/
│   │   ├── GLOSSARY.md
│   │   └── docs/adr/
│   └── ...
└── excalidraw-app/
    ├── GLOSSARY.md
    └── docs/adr/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_
