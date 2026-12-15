# Domain docs

Single bounded context. If `GLOSSARY.md` exists at the repo root, use its exact terms in issues, proposals, and test names. Read ADRs in `docs/adr/` that touch the area before changing it. If neither exists, proceed silently; they are created lazily when a term or decision is actually resolved.

Rules that no check can express:

- If a concept has no glossary term, reconsider the wording or note the gap rather than inventing a synonym.
- If an output contradicts an ADR, say so explicitly instead of silently overriding it.
