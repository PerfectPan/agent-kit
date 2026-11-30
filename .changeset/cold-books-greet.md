---
"@rivus/agent-kit": patch
---

Keep a locator's `memberKeys` when the ledger is read back: the ledger read dropped them, so a Kimi Code `[[hooks]]` entry the kit had installed was reported `deleted-externally` by `verify` and left in place by `uninstall`. A ledger that 0.26.0 to 0.28.0 wrote gets the keys of those entries restored as it is read, from the hook files the install adapters declare, so they verify and uninstall as well; `inventory` reports them as stored. With `legacyMarkers`, the legacy scan of a Kimi Code configuration finds a hook by its event and command as the ledger holds it, so the kit's own hooks are not taken for a legacy install on a reinstall, and an older version's untracked hooks are removed one per event.
