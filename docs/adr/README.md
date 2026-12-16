# Architecture decision records

The few decisions that shape the whole codebase, written out with the options that lost and what each choice costs. Every other decision is one row in [`../decisions.md`](../decisions.md); an ADR expands a row, it doesn't replace it.

Write a new ADR when a choice changes how many parts of the code are built, would be expensive to reverse, or is one a reviewer will ask "why not X?" about. Number them in order; never renumber. To reverse one, write a new ADR that supersedes it.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-own-http-server.md) | Own C++ HTTP and WebSocket server on epoll | Accepted, 2026-02 |
| [0002](0002-one-event-loop-plus-workers.md) | One event loop; slow work on worker threads | Accepted, 2026-12 |
| [0003](0003-local-first-todos.md) | Forge owns the to-dos and syncs to the automation repo in batches | Accepted, 2026-12-10 |
| [0004](0004-assistant-skill-routing.md) | Assistant picks one skill group before answering | Accepted, 2026-12-08 |
| [0005](0005-public-edge-pangolin.md) | Public reach through Pangolin on a small VPS | Accepted, 2026-12-13; build behind Gate B |
