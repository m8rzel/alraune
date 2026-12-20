# Sicherheit

## Lücken melden

Bitte melde Sicherheitslücken **nicht** als öffentliches Issue, sondern vertraulich über
GitHub: im Repo unter **Security → Report a vulnerability**
([Private Vulnerability Reporting](https://docs.github.com/de/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)).

Hilfreich sind:

- betroffener Teil (App, Sync-Server, Protokoll, Handy-App) und Version oder Commit,
- Schritte zum Nachstellen und was ein Angreifer damit erreicht,
- ob die Lücke schon anderswo bekannt ist.

Wir bestätigen den Eingang in der Regel innerhalb weniger Tage und sagen dir, wie es weitergeht.
Bitte gib uns Zeit für einen Fix, bevor du Details veröffentlichst. Wer verantwortungsvoll meldet,
wird auf Wunsch in den Release-Notizen genannt.

## Unterstützte Versionen

Sicherheitsfixes gibt es nur für den neuesten Stand von `main` und die jeweils neueste Version
der App. Für den gehosteten Dienst (Alraune Cloud) spielen wir Fixes selbst ein.

## Stand der Kryptografie

Teilen und Abgleichen sind Ende-zu-Ende verschlüsselt, **das Protokoll und der Code wurden aber
nicht extern geprüft**. Aufbau, Bedrohungsmodell und bekannte Grenzen stehen in
[`docs/KRYPTO.md`](docs/KRYPTO.md). Befunde dazu sind besonders willkommen.

## Außerhalb des Rahmens

- Angriffe, die bereits vollen Zugriff auf den entsperrten Mac voraussetzen.
- Lücken in den angebundenen CLIs (Claude Code, Codex, Gemini CLI, OpenCode, Grok) selbst;
  bitte direkt an deren Anbieter melden.
- Last- und Denial-of-Service-Tests gegen die Alraune Cloud.
