# Glossary map

This repo is multi-context: each package or app owns its own `GLOSSARY.md`. Read the ones relevant to the
topic before exploring. A context without a `GLOSSARY.md` yet has none — proceed without it;
`/domain-modeling` creates them lazily.

| Context                   | Glossary                        | ADRs                        |
| ------------------------- | ------------------------------- | --------------------------- |
| core editor library       | `packages/excalidraw/GLOSSARY.md` | `packages/excalidraw/docs/adr/` |
| elements & scene logic    | `packages/element/GLOSSARY.md`    | `packages/element/docs/adr/`    |
| shared constants/helpers  | `packages/common/GLOSSARY.md`     | `packages/common/docs/adr/`     |
| geometry & math           | `packages/math/GLOSSARY.md`       | `packages/math/docs/adr/`       |
| import/export & utilities | `packages/utils/GLOSSARY.md`      | `packages/utils/docs/adr/`      |
| hosted web application    | `excalidraw-app/GLOSSARY.md`      | `excalidraw-app/docs/adr/`      |
| fractional indexing       | `packages/fractional-indexing/GLOSSARY.md` | `packages/fractional-indexing/docs/adr/` |
| laser pointer geometry    | `packages/laser-pointer/GLOSSARY.md` | `packages/laser-pointer/docs/adr/` |

System-wide decisions live in `docs/adr/`.
