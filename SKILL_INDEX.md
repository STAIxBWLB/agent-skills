# Skill Index

Maru bundled skill catalog. Each skill lives at `skills/<name>/SKILL.md`.
`manifest.json` is the machine-readable source of truth; keep this index in
sync with it.

## Runtime And Shared Helpers

- `lib/channel-routing.md` selects the channel skill for each requested effect.
- `envs/default/` — shared Python/Node runtime scaffold for document, graph, and workspace skills.
- `lib/vault_adapter.md` — vault access contract for vault-facing skills (vmem tools).
- `lib/scratchpad_adapter.md` — scratchpad path contract for skills that read or write scratchpad collections.

## Skills

- Document toolkits: `pptx-toolkit`, `xlsx-toolkit`, `md2docx`
- Academic decks (editable .pptx): `academic-pptx`
- Korean writing: `gaejosik`, `yunmun`
- Social channels: `linkedin-manager`
- Slide deck prompts: `canva-deck`, `notebooklm-deck`, `gpt-images-deck`
- Project workflows: `business-unit-lifecycle`
- IO and inbox/outbox: `io-mso`, `io-gws`, `io-telegram`, `io-kakao`, `inbox-intake`, `inbox-process`, `meeting-notes`, `meeting-source-review`, `share-outbox`
- Task and git: `task-management`, `git-sync`, `merge-deploy`
- Ideation and drafts: `ideation-drafts`, `draft-writer`

## Install

Skills are installed by the Maru app (Skills UI) or `maru skills sync`;
deployment ships through the `skills-channel` OTA bundle. See
`README.md` (Release flow) for the pipeline.
