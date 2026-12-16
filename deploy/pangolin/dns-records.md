# DNS and account checklist for public Forge

Used at Gate B, step 5 of [README.md](README.md). Your DNS is on Cloudflare. `example.com`
stands for your domain and `VPS_IP` for the VPS's public IPv4 address. Add nothing here before
Phases 1 to 4 pass: a new name shows up in public certificate logs within minutes and scanners
follow.

## Records

| Type | Name | Value | Proxy | Why |
|---|---|---|---|---|
| A | `forge` | `VPS_IP` | DNS only (grey cloud) | The public Forge address. Grey cloud, so TLS ends on your VPS, not at Cloudflare. |
| A | `pangolin` | `VPS_IP` | DNS only | Pangolin's dashboard (the installer's default name). Only you sign in here. |
| CAA | `@` | `0 issue "letsencrypt.org"` | | Only Let's Encrypt may issue certificates for the domain. |
| CAA | `@` | `0 issuewild ";"` | | Nobody may issue wildcard certificates. |
| CAA | `@` | `0 iodef "mailto:YOUR_ADDRESS"` | | Where a CA reports a refused request (optional). |
| TXT | `@` | `v=spf1 -all` | | No server may send mail as the domain. |
| TXT | `_dmarc` | `v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s` | | Receivers reject mail that claims to be from the domain or any subdomain. |
| MX | `@` | `.` priority 0 | | "Null MX" (RFC 7505): the domain takes no mail. Skip it if you ever add mail. |
| TXT | `*._domainkey` | `v=DKIM1; p=` | | Empty DKIM key: no signing key is valid. |

Use one A record per name, not the wildcard `*` record from the Pangolin docs: only the names
you list exist, so a typo or a forgotten resource can't answer on the internet. If you add an
AAAA (IPv6) record later, add one for each A record and rerun `scripts/hosting/edge-check.sh`.

If the domain already sends mail (for example, a mailbox provider), skip the SPF, DMARC, null MX
and DKIM rows and keep the provider's records instead.

## Account hygiene (each one can take over the site)

- [ ] **Registrar:** registrar lock (transfer lock) on, 2FA on, auto-renew on, contact email current.
- [ ] **Cloudflare:** 2FA on. An API token, if any, limited to this one zone and DNS edit only.
      Look at Audit Log once a month.
- [ ] **VPS provider:** 2FA on. Console password login off, SSH keys only (vps-harden.sh).
- [ ] **Pangolin dashboard:** 2FA on for your account (Profile > Two-factor), signup off
      (pangolin-config-hardening.yml). One admin account: yours.
- [ ] **GitHub:** 2FA on (Forge's code and the deploy key live there).
- [ ] **Forge:** every admin enrolled in two-step login (L3) before the record goes live.

## Check

From any shell:

```bash
dig +short A forge.example.com          # VPS_IP
dig +short CAA example.com              # the two or three CAA lines
dig +short TXT _dmarc.example.com       # v=DMARC1; p=reject; ...
scripts/hosting/edge-check.sh https://forge.example.com
```

Works if: the A record shows the VPS address, CAA and DMARC come back as written, and
edge-check ends with "all checks passed".
