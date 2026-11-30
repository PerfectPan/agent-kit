---
"@rivus/agent-kit": patch
---

List a Kimi Code `[[hooks]]` entry the legacy scan finds as a hook: `findLegacy` reported an older version's untracked Kimi Code hook without its `event` and `command`, because such an entry sits at `/hooks` with its event in the element itself, and its locator's `member` joins the event and the command. The entry is now listed with the event it names and its bare command, under the locator the ledger holds, which identifies it by both; the hooks of the other agents and non-hook entries such as plugins and extensions are listed as before.
