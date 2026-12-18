# Quellen: Format

Eine Quelle ist ein Git-Repo, das sich über eine der folgenden Adressen eintragen lässt:

- `besitzer/repo` (GitHub)
- eine https-Adresse
- eine SSH-Adresse (`git@…`)

Private Repos gehen über die eigene Git-Anmeldung.

Vor dem Eintragen zeigt die App, was im Repo steckt. Eingetragen wird erst auf Klick. Danach installiert die App noch nichts: Plugins, Skills und Connectors werden einzeln übernommen.

Eine Quelle braucht mindestens einen der drei Teile:

| Teil | Ort im Repo | Format |
|---|---|---|
| Plugins | `.claude-plugin/marketplace.json` | Marktplatz-Format von Claude Code |
| Skills | `skills/<name>/SKILL.md` | SKILL.md mit Frontmatter `name` und `description`. `name` muss dem Ordnernamen entsprechen. Weitere Dateien im Ordner werden mitkopiert, Verknüpfungen und `.git` nicht. |
| Connectors | `.mcp.json` | Format von Claude Code: `{ "mcpServers": { "<name>": { … } } }` |

Name der Quelle:

- Er kommt aus `marketplace.json`.
- Ohne diese Datei gilt der Repo-Name.

Für den Namen gelten dieselben Regeln wie für Marktplätze. Namen, die nach Anthropic aussehen, sind dem offiziellen Konto vorbehalten.

## Connector-Liste (`.mcp.json`)

```json
{
  "mcpServers": {
    "wetter": {
      "type": "http",
      "url": "https://wetter.example/mcp",
      "headers": { "Authorization": "Bearer ${WETTER_TOKEN}" },
      "description": "Wetterdaten"
    },
    "lokal": {
      "command": "npx",
      "args": ["-y", "lokal-mcp@1.0.0"],
      "env": { "API_KEY": "${API_KEY}" }
    }
  }
}
```

- **Name:** Buchstaben, Ziffern, `-` und `_`, höchstens 40 Zeichen.
- **Entfernte Server:**
  - Sie brauchen `url`, und die Adresse muss mit https beginnen.
  - Als `type` gilt `http` oder `sse`; ohne Angabe ist es `http`.
- **Lokale Server:** Sie brauchen `command`, `args` ist optional.
- **Nur im Repo lauffähig:** Übernommen wird nur die Befehlszeile, nicht die Dateien des Repos. Einträge mit Platzhaltern (etwa `${CLAUDE_PLUGIN_ROOT}`) oder relativen Pfaden (`./…`) in `url`, `command` oder `args` bietet die Quelle deshalb nicht an. Solche Server gehören in ein Plugin.
- **Werte:** Feste Werte werden übernommen. Platzhalter wie `${…}` bleiben leer und werden nach dem Übernehmen als fehlend gemeldet. Der Nutzer trägt sie selbst ein.
- **Übernommene Connectors:**
  - Sie kommen **ausgeschaltet** an und tragen die Herkunft „Aus der Quelle <name>“ mit „ungeprüft“.
  - Erst nach dem Ansehen und Einschalten bekommt eine Harness sie.

## Prüfen und Aktualisieren

„Prüfen“ vergleicht Plugins, Skills und Connectors der Quelle mit dem eingetragenen Stand. Danach zeigt es, was neu ist, was sich geändert hat und was entfällt.

„Übernehmen“ aktualisiert nur die Quelle. Schon übernommene Skills und Connectors ändern sich dabei nicht.
