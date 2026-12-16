# Fixes

Everything about Forge fixes lives in this folder, so the history is in the repo and not in chats.

| File | What it holds | Who writes it |
|---|---|---|
| [`open.md`](open.md) | Every open fix and to-do, numbered. Nothing is built until Michael says go on an item | Added when Michael reports something; status changed when he decides |
| [`2026-12.md`](2026-12.md) | Fixes and additions shipped in December 2026, one row each with its PR | The PR that ships an item moves its row from `open.md` here |
| [`attempts.md`](attempts.md) | Every fix that was tried and failed, was dropped, or had to be redone, with the evidence | Whoever finds out it failed |

Rules:
1. Before fixing anything, search `attempts.md` for the area. If a row matches, read it before you try again.
2. When a fix is reverted, needs a follow-up PR to work, or is measured and gives no gain, add a row to `attempts.md` in the same PR that learns it.
3. Item numbers in `open.md` never change and are never reused. Check the highest number before adding.
4. A new month starts a new file (`2027-01.md`).
5. Decisions go in [`../decisions.md`](../decisions.md), not here.
