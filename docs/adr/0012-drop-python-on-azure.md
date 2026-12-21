# ADR 0012: Fastify is the only backend stack; Python on Azure Functions is dropped

Date: 2026-12-20. Status: accepted. Supersedes [ADR 0006](0006-python-on-azure-functions.md).

## Context

ADR 0006 added Python on Azure Functions for one product's estate. That product's repos have their own config, which keeps its own copies of both skills. Nothing built with this config uses Python or Azure, yet every session loaded the stack's lines in `AGENTS.md` and its two skill descriptions.

## Decision

`python-architecture` and `azure-functions-architecture` are removed, along with the stack's lines in `AGENTS.md` and in the agents. Fastify is the one backend stack.

## Alternatives

- **Keep `python-architecture` as a general Python stack.** Rejected: no project here uses it, and an unused stack goes stale unnoticed.

## Consequences

- An existing Python repo is still matched as it is ("Match what an existing project already uses"); it has no architecture skill here.
- Tools that read any repo keep recognising Python: the feature map's project markers, `repo-onboarding` and archify's Code Analysis.
- `install.mjs --update` removes the two skills' links from the tools' folders.
- Bringing the stack back means restoring both skills from tag `v1.4.0` and a new ADR.
