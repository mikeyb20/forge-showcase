# 0005. Public reach through Pangolin on a small VPS

Status: accepted 2026-12-13 (D-101); the VPS is bought only after Michael's go/no-go at Gate B. Kit: `deploy/pangolin/`.

## Context
Forge runs on a home PC and was tailnet-only. The goal changed to proving it can run safely on Michael's own domain, with guests who don't install Tailscale, while staying hosted at home.

## Options
| Option | For | Against |
|---|---|---|
| Domain DNS to the Tailscale address | Free, no new exposure | Still tailnet-only: guests need Tailscale (kept as the fallback) |
| Tailscale Funnel | Built in | Only serves `ts.net` names, not his domain |
| Cloudflare Tunnel (+ Access) | Free, easy | Cloudflare decrypts all traffic; free plan limits media streaming |
| Port forward on the home router | No middleman | Exposes the home IP; ISP may block or use CGNAT |
| **Pangolin (open source) on a small VPS + Newt connector at home** | Own domain, home IP hidden, open source, a kill switch that leaves the tailnet working | A VPS to pay for and patch; TLS ends on the VPS |

## Decision
Pangolin on a VPS, with hardening, auditing and isolation done first (plan phases 1-4 and 6), whether or not the VPS is ever bought.

## Consequences
- Hardening work landed regardless: sandboxed service user (H9), audit A-1 to A-27, 2FA, lockout, guest limits, security alerts.
- `scripts/hosting/kill-switch.sh off` takes the public path down in seconds; `docs/incident.md` is the runbook.
- `trusted_proxies` must name the Newt connector, or every visitor shares one rate-limit bucket (audit A-18).
