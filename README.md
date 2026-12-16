# Leitstand

Native macOS-App: ein Koordinator führt deine Projekte, verteilt Arbeit auf Threads und führt jeden Thread mit der
passenden Harness (Claude Code, Codex, Gemini CLI, OpenCode) aus – lokal, jeder Thread im eigenen Git-Worktree.

## Starten

```bash
npm install
npm run dev
```

Zweite, getrennte Instanz (z. B. um den Gerätewechsel lokal zu testen):

```bash
LEITSTAND_DATA_DIR=/tmp/leitstand-b LEITSTAND_DEVICE_NAME=Testgerät npm run dev
```

## Prüfen

```bash
npm run typecheck
npm test
npm run build
```

Architektur und Regeln: `docs/ARCHITEKTUR.md`. Plan: `docs/plan.txt`. Design-Entwurf: `docs/design/`.
