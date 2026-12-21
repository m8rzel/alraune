# Sources: format

A source is a Git repo that can be added via one of the following addresses:

- `owner/repo` (GitHub)
- an https address
- an SSH address (`git@…`)

Private repos work through your own Git credentials.

Before adding, the app shows what the repo contains. It is only added when you click. Even then the app installs nothing yet: plugins, skills and connectors are taken over individually.

A source needs at least one of these three parts:

| Part | Location in the repo | Format |
|---|---|---|
| Plugins | `.claude-plugin/marketplace.json` | Claude Code marketplace format |
| Skills | `skills/<name>/SKILL.md` | SKILL.md with frontmatter `name` and `description`. `name` must match the folder name. Other files in the folder are copied along, symlinks and `.git` are not. |
| Connectors | `.mcp.json` | Claude Code format: `{ "mcpServers": { "<name>": { … } } }` |

Name of the source:

- It comes from `marketplace.json`.
- Without that file, the repo name is used.

The same rules apply to the name as to marketplaces. Names that look like Anthropic are reserved for the official account.

## Connector list (`.mcp.json`)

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

- **Name:** letters, digits, `-` and `_`, at most 40 characters.
- **Remote servers:**
  - They need `url`, and the address must start with https.
  - `type` is `http` or `sse`; if omitted it is `http`.
- **Local servers:** they need `command`, `args` is optional.
- **Only runnable inside the repo:** only the command line is taken over, not the repo's files. Entries with placeholders (such as `${CLAUDE_PLUGIN_ROOT}`) or relative paths (`./…`) in `url`, `command` or `args` are therefore not offered by the source. Such servers belong in a plugin.
- **Values:** fixed values are taken over. Placeholders like `${…}` stay empty and are reported as missing after taking over. The user fills them in.
- **Connectors taken over:**
  - They arrive **switched off** and carry the origin "From source <name>" marked "unverified".
  - Only after you review and switch them on does a harness get them.

## Checking and updating

"Check" compares the source's plugins, skills and connectors with the state that was added. It then shows what is new, what has changed and what is gone.

"Apply" only updates the source. Skills and connectors already taken over do not change.
