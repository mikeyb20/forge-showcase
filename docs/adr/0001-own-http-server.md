# 0001. Own C++ HTTP and WebSocket server on epoll

Status: accepted, 2026-02 (D-83). Source: [`../library_evaluation.md`](../library_evaluation.md).

## Context
Forge is a learning project as much as a product: the point was to understand how a web server works from the socket up. It serves one household plus a few guests, so raw throughput matters less than control and understanding.

## Options
| Option | For | Against |
|---|---|---|
| A C++ framework (Drogon, Crow, Boost.Beast) | Mature, fewer bugs to find | Hides the parts the project is meant to teach |
| Node, Go or Python backend | Faster to build features | Not the skill being practised |
| **Own server on POSIX sockets + epoll** | Every layer is readable and testable; no framework upgrades | Every protocol bug is ours: parsing, ranges, WebSocket framing |

The rule from `library_evaluation.md`: build what teaches the most and is safe to build (HTTP parser, router, WebSocket framing, JWT signing, rate limiter, pool, migrations); use established libraries where a bug is a security hole or the spec is huge (JSON, TLS, Argon2 via libsodium, gzip, image decode, libpq).

## Consequences
- Protocol correctness needs its own tests and fuzzing: libFuzzer runs on the HTTP parser, multipart stream, WebSocket frames and image decoding (`server/fuzz/`).
- Fixes like pipelined requests (fix 29) and `Expect: 100-continue` (fix 31) were ours to find and make.
- TLS is never ours: `tailscale serve` (and later the edge) terminates it in front of the server.
