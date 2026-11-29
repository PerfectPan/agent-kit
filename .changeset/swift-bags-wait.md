---
"@rivus/agent-kit": patch
---

Resolve planned paths with forward separators on Windows, where realpath answers with backslashes: two spellings of one directory were judged overlapping locators. A ledger that 0.28.0 and earlier wrote on Windows is read in the new spelling, so its records still match what the kit resolves.
