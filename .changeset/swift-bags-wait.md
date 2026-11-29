---
"@rivus/agent-kit": minor
---

Resolve planned paths with forward separators on Windows, where realpath answers with backslashes: two spellings of one directory were judged overlapping locators. A ledger that 0.28.0 and earlier wrote on Windows mixed the two spellings of one path; it is migrated as it is read, wherever it is stored, so its records still match what the kit resolves. A ledger that holds a path from a drive root is written as schema version 3, and a POSIX ledger stays version 2: an application on 0.28.0 or earlier that shares a user-level ledger on Windows gets `LedgerVersionUnsupported` until it upgrades, instead of acting on paths it never resolved. Records that fall together once migrated are settled as one spelling would have settled them: directory claims merge, the latest kept record stays; two entries for one locator are refused, and `doctor` reports which key and what to do.
