---
"@rivus/agent-kit": patch
---

Resolve planned paths with forward separators on Windows, where realpath answers with backslashes: two spellings of one directory were judged overlapping locators.
