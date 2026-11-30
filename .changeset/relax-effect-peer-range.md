---
"@rivus/agent-kit": patch
"@rivus/agent-kit-collab": patch
---

Relax the optional `effect` peer dependency from an exact version to `^4.0.0` so compatible Effect 4.x hosts can upgrade `effect` or the kit independently while still resolving one shared Effect copy per process.
