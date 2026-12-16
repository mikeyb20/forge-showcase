# Public Forge edge kit (Pangolin on a VPS)

Lane L7 of the public-Forge plan. **Apply only after Gate B**: Phases 1 to 4 have passed (box
isolation, smaller surface, app hardening, audit) and you have said go. Nothing here costs money
until step 1. Until then Forge stays on the ts.net address, and if the answer is no, this folder
just sits here.

```
guest ──https──> VPS: Traefik (TLS, CrowdSec, path rules) ──WireGuard──> homebox: Newt ──> Forge 127.0.0.1:8080
you   ──tailnet──────────────────────────────────────────────────────> homebox: tailscale serve ──> Forge
```

No port opens at home, your home IP stays hidden, and the tailnet path never touches the VPS.

## Files

| File | Goes to | Step |
|---|---|---|
| `vps-harden.sh` | VPS, run once | 1 |
| `pangolin-config-hardening.yml` | merge into `/opt/pangolin/config/config.yml` | 2 |
| `traefik-accesslog.yml` | merge into `/opt/pangolin/config/traefik/traefik_config.yml` | 3 |
| `crowdsec/logrotate-pangolin-traefik` | VPS `/etc/logrotate.d/pangolin-traefik` | 3 |
| `newt.service`, `newt.env.example`, `newt.nft` | homebox | 4 |
| `../homebox/logrotate-forge` | homebox `/etc/logrotate.d/forge` | 4 |
| `../../scripts/hosting/kill-switch.sh` | homebox `/usr/local/sbin/forge-kill-switch` | 4 |
| `blueprint.yaml` | Pangolin dashboard, Settings > Blueprints | 5 |
| `dns-records.md` | Cloudflare | 5 |
| `../../scripts/hosting/edge-check.sh` | run from outside the tailnet | 5, 7 |
| `crowdsec/forge-login-bf.yaml` | VPS `/opt/pangolin/config/crowdsec/scenarios/` | 6 |

Every Pangolin key in these files was checked against docs.pangolin.net on 2026-12-13 (Newt
1.22.2 was the newest release then). Pangolin moves fast: if a step's screen or key looks
different, stop and check the page named in that file's header.

## Before you start (all must be true)

- Gate A passed; the audit findings file has no open item tagged for the edge.
- Forge has `allowed_origins` (L2) and every admin has two-step login (L3).
- Forge's media links no longer carry the login token in `?token=` (L2/L3 finding). Until
  they do, step 3's log check is what keeps tokens off the VPS disk.
- Existing avatars no longer use guessable names: since PR 193 new uploads get random names,
  but older files keep `/storage/avatars/<userId>.<ext>` until renamed (a one-off script that
  renames each file and updates `users.avatar_path`) or until each user uploads again.
- You know the hostname, for example `forge.example.com`, and you have 2FA on Cloudflare,
  GitHub and the registrar (`dns-records.md`, "Account hygiene").

## 1. VPS: buy, Tailscale, harden

Make a VPS in a Toronto region with Ubuntu 24.04 LTS, at least 1 GB RAM (Pangolin, Traefik,
Gerbil and CrowdSec run together; see Pangolin's "Choosing a VPS" page), and your SSH key added
at creation. Then, from your PC:

```bash
ssh root@VPS_IP
curl -fsSL https://tailscale.com/install.sh | sh && tailscale up --ssh=false
tailscale ip -4
```

Works if: the last line prints a `100.x.y.z` address and the VPS shows up in your Tailscale admin
page. Reconnect over Tailscale, copy the script over, and run it:

```bash
exit
scp deploy/pangolin/vps-harden.sh root@VPS_TAILSCALE_IP:/root/
ssh root@VPS_TAILSCALE_IP 'bash /root/vps-harden.sh'
```

Works if: it ends with `Done. SSH now only answers on tailscale0`, `ssh root@VPS_IP` (the public
address) now times out, and `ssh root@VPS_TAILSCALE_IP` still works.

## 2. VPS: Pangolin

```bash
ssh root@VPS_TAILSCALE_IP
cd /opt && curl -fsSL https://static.pangolin.net/get-installer.sh | bash && sudo ./installer
```

Answer: Community edition; base domain `example.com`; dashboard `pangolin.example.com`; your
email; Gerbil yes; SMTP no; CrowdSec yes if it asks (otherwise step 6 adds it). The dashboard
needs its DNS record first: add the `pangolin` A record from `dns-records.md` before you run it.

Then, before creating any site:

1. Merge `pangolin-config-hardening.yml` into `/opt/pangolin/config/config.yml` (nano; keep
   what the installer wrote, add or change only those keys).
2. In `/opt/pangolin/docker-compose.yml`, delete the `21820:21820/udp` line under `gerbil`
   (that port is for Pangolin's client app, which you don't use).
3. Restart and sign in:

```bash
cd /opt/pangolin && sudo docker compose up -d && sudo docker compose ps
```

Works if: every container shows `running` (`healthy` where it has a check),
`https://pangolin.example.com` opens the setup page with a valid certificate, you create your
admin account there, and you turn on two-factor in your Pangolin profile.

The `gerbil.subnet_group` change keeps Pangolin's tunnel addresses out of `100.64.0.0/10`, the
range Tailscale uses on the same VPS. [VERIFY on the day: if `docker compose logs gerbil` shows
errors about the subnet, put the default back and run `tailscale up --netfilter-mode=off`
instead.]

## 3. VPS: access log without tokens, 30-day keep

Merge `traefik-accesslog.yml` into `/opt/pangolin/config/traefik/traefik_config.yml`, then:

```bash
sudo docker exec traefik traefik version        # needs v3.6 or later for queryParameters
sudo cp /root/logrotate-pangolin-traefik /etc/logrotate.d/pangolin-traefik   # scp it over first
cd /opt/pangolin && sudo docker compose restart traefik
sudo logrotate -d /etc/logrotate.d/pangolin-traefik 2>&1 | tail -3
```

Works if: the version is 3.6 or newer, Traefik comes back `running`, and logrotate's dry run shows
no error. (The token check runs in step 5, once Forge is reachable.)

## 4. homebox: Newt, firewall, kill switch, logs

On homebox, from the Forge checkout. First create the site in the Pangolin dashboard (Sites >
Add site > Newt, name it `homebox`) and keep its ID, secret and endpoint for the env file.

```bash
cd ~/code/forge
sudo useradd --system --no-create-home --shell /usr/sbin/nologin newt
wget -O /tmp/newt https://github.com/fosrl/newt/releases/download/1.22.2/newt_linux_amd64
sha256sum /tmp/newt      # compare with the SHA-256 shown on the GitHub release page
sudo install -m 0755 -o root -g root /tmp/newt /usr/local/bin/newt
sudo install -d -m 0700 /etc/newt
sudo install -m 0600 deploy/pangolin/newt.env.example /etc/newt/newt.env
sudo nano /etc/newt/newt.env     # paste NEWT_ID, NEWT_SECRET, PANGOLIN_ENDPOINT from the dashboard
sed "s/VPS_PUBLIC_IP/$(dig +short A pangolin.example.com | head -n1)/" deploy/pangolin/newt.service \
  | sudo tee /etc/systemd/system/newt.service >/dev/null
sudo install -d -m 0755 /etc/nftables.d
sudo install -m 0644 deploy/pangolin/newt.nft /etc/nftables.d/newt.nft
sudo install -m 0755 scripts/hosting/kill-switch.sh /usr/local/sbin/forge-kill-switch
sudo install -m 0644 deploy/homebox/logrotate-forge /etc/logrotate.d/forge
sudo systemctl daemon-reload && sudo systemctl enable --now newt
sleep 5; systemctl is-active newt; sudo journalctl -u newt -n 20 --no-pager
sudo -u newt curl -sS -m 5 -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/api/health
sudo -u newt curl -sS -m 5 http://127.0.0.1:5432 ; echo "postgres from newt: exit $?"
```

Works if: `newt` is `active`, its log shows it connected (no repeating errors), the site shows
Online in the dashboard, Forge answers `200` to the newt user, the Postgres line fails
(exit code 7, "connection refused" from the firewall's reject), and
`sudo nft list table inet newt_egress` shows the table (newt.service loads it on every start).

Forge config (`/etc/forge/server.conf`), then `sudo systemctl restart forge`:

```
security_alerts_enabled=true
allowed_origins=https://forge.example.com
```

`allowed_origins` (L2, PR 183) is read together with the existing `allowed_origin` (the ts.net
address), so keep that line. When L2's second PR adds `ws_query_token`, also set
`ws_query_token=false` once every phone runs the new APK.

`trusted_proxies=127.0.0.1` stays as it is: Newt, like `tailscale serve`, reaches Forge from
127.0.0.1 and passes the guest's address in `X-Forwarded-For`, which Traefik sets.

Works if: `curl -sS http://127.0.0.1:8080/api/health` answers and
`sudo forge-kill-switch status` prints `public Forge: ON`.

## 5. DNS, rules, outside check

1. Add the records in `dns-records.md` (the `forge` A record last).
2. Pangolin dashboard > Settings > Blueprints: paste `blueprint.yaml` with your hostname and
   site Identifier filled in, and apply. Open the new resource and make sure its Rules are
   switched on and listed in the same order.
3. From a machine that is not on your tailnet (laptop on a phone hotspot, or ask Claude to run
   it from a cloud session):

```bash
scripts/hosting/edge-check.sh https://forge.example.com
```

Works if: it ends with `edge-check: all checks passed`. Any FAIL line names the path or check;
fix it (or `sudo forge-kill-switch off`) before anyone gets the link.

Token check: sign in on the public address, play a song, then on the VPS:

```bash
grep -c 'token=' /opt/pangolin/config/traefik/logs/access.log
```

Works if: it prints `0`. Pangolin's own HTTPS request logs (dashboard, Logs) store the query
string and request headers, so until Forge's media links stop carrying `?token=` (L2 follow-up)
they hold login tokens: turn request logging off for the organisation, or if the screen only
offers retention, pick the shortest. [VERIFY the setting's name on the day.]

Real-address and spoofing check (audit A-18): from the non-tailnet machine, send a request
with fake forwarding headers:

```bash
curl -s -o /dev/null -H 'X-Forwarded-For: 6.6.6.6' -H 'X-Forwarded-Proto: http' https://forge.example.com/
curl -s ifconfig.me; echo
```

Then on homebox:

```bash
sudo tail -n 50 /var/log/forge/server.log | grep -o '"client_ip":"[^"]*"' | sort | uniq -c
```

Works if: you see the address that `ifconfig.me` printed, and never `6.6.6.6` or only
`127.0.0.1`. (The `X-Forwarded-Proto` header is overwritten by the blueprint's
`request-headers`; if signing in on the public site ever stops keeping you signed in, check that
first.) That proves Traefik's `X-Forwarded-For` reaches Forge
through Newt, which the lockout, the alerts and the logs all rely on.

## 6. VPS: CrowdSec bans for Forge login guessing

If the installer didn't add CrowdSec, follow Pangolin's CrowdSec guide
(docs.pangolin.net/self-host/community-guides/crowdsec) first. Then:

```bash
sudo mkdir -p /opt/pangolin/config/crowdsec/scenarios
sudo cp /root/forge-login-bf.yaml /opt/pangolin/config/crowdsec/scenarios/   # scp it over first
cd /opt/pangolin && sudo docker compose restart crowdsec
sudo docker exec crowdsec cscli scenarios list | grep -E 'forge/login-bf|http-'
sudo docker exec crowdsec cscli bouncers list
```

Works if: `forge/login-bf` is listed as enabled and the Traefik bouncer shows up. Test from the
non-tailnet machine: 12 bad logins in a row
(`for i in $(seq 12); do curl -s -o /dev/null -w '%{http_code} ' -X POST -H 'Content-Type: application/json' -d '{"username":"nobody","password":"wrong-password-123"}' https://forge.example.com/api/v1/auth/login; done`)
end in `403`s, `cscli decisions list` shows that address, and your phone gets
"Forge: many failed logins" only after 20 (that is Forge's own alert). Remove the test ban with
`sudo docker exec crowdsec cscli decisions delete --ip YOUR_TEST_IP`.

## 7. Soft launch

Invite one guest. For a week, read once a day: the alerts on your phone,
`sudo docker exec crowdsec cscli alerts list` on the VPS, and
`sudo tail -n 200 /var/log/forge/server.log` on homebox. Run `edge-check.sh` after every Forge
deploy. If anything looks wrong: `sudo forge-kill-switch off`, then `docs/incident.md`.
