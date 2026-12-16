# ACs checked by hand or retired

`scripts/ac-trace.py` reads this table. List an AC here only when no automated test can or should name it, with the reason. ACs the release record already marks as hand checks (`[ ]` rows in `docs/spec/05-release.md`) are picked up from there and need no row.

Status: `manual` (checked by a person, say where), `retired` (superseded, say by what), `missing` (a known gap, say what test would cover it).

| AC | Status | Reason |
|---|---|---|
| AC-132 | retired | Superseded by D-79: the header panel keeps its own unsaved chat; saved chats live on `/assistant` |
