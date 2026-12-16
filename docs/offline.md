# Offline mode

Goal: with the internet down but home Wi-Fi and power up, Forge still serves music and files, and the
offline knowledge library (Kiwix ZIMs) is one tap away. Design and the choices behind it:
[Forge offline mode: design proposal](https://claude.ai/artifact/JkzY3eiaqSdVSBfUXk2yif) (2026-11-22).
Chosen then: library as a link to kiwix-serve (A1; since F-40 / D-75 the Library is a Forge page over
kiwix-serve, see below), Tailscale as the only path, proven by the outage drill (B1),
library + a backup copy on an external drive (C1). Forge does not depend on arc_os; a local LLM
assistant is separate work using a standard runtime on this PC.

## Pieces

| Piece | Where | What it does |
| --- | --- | --- |
| `kiwix-serve` | [`deploy/offline/kiwix-serve.service`](../deploy/offline/kiwix-serve.service) | Serves every ZIM in `/srv/library/library.xml` on `127.0.0.1:8090` under `/kiwix/` |
| Front door | `tailscale serve` | Sends `https://<box>.<tailnet>.ts.net/kiwix/` to kiwix-serve, everything else to Forge. Also `/kiwix` on the games origin `:8443` (`docs/games.md` step 4b), where books with their scripts on open (D-111) |
| Library page | Web sidebar "Library" (`/library`, F-40) | Forge page: books, search, articles in a frame with the Forge theme. Talks to `/kiwix/` from the browser (`libraryApi` in `@forge/sdk`); no Forge server route |
| Library link | Phone More > Tools > Library | Opens `<server>/kiwix/` in the browser (`libraryApi.url()`) until the phone screen ships (M-45) |
| Library upkeep | [`scripts/library.sh`](../scripts/library.sh) | `index` (rebuild `library.xml`), `verify` (`sha256sum -c`), `mirror` (copy to another drive + verify) |
| Drive backup | [`scripts/backup.sh`](../scripts/backup.sh), `FORGE_BACKUP_DRIVE_REPO` | Extra restic repo on the backup drive (`/mnt/storage`); skipped with exit 2 if the drive isn't mounted |
| Library + models copy | [`deploy/offline/forge-mirror.*`](../deploy/offline/) | Nightly 04:30 copy of `/srv/library` and `/srv/models` to `/mnt/storage/forge-backup/` |
| Library check | [`deploy/offline/forge-library-verify.*`](../deploy/offline/) | Monthly `sha256sum -c` of the live library and its copy |
| Outage drill | [`scripts/outage-drill.sh`](../scripts/outage-drill.sh) | Box-side PASS/FAIL checks with the WAN cable out; changes nothing |

## Setup (on the Forge box)

Do [hosting-homebox.md](hosting-homebox.md) H0 to H4 first (Forge as a service, clean database,
backups). Install the timer units with `FORGE_REPO=$HOME/forge-main`.

The Forge box is the PC Forge runs on (`homebox`); `kiwix-serve.service` runs as that user. Edit
`User=`/`Group=` if Forge moves to another account.
Until step 4 is done, Forge's Library page shows "Library is not set up".

1. **Drives and library.** Do [Storage on homebox](#storage-on-homebox) steps 1 to 5 first: they
   mount the drives, move Forge's files and copy the library to `/srv/library`.
2. **kiwix-tools.** Install the official static build from download.kiwix.org (kiwix-serve and
   kiwix-manage into `/usr/local/bin`). The distro package may be too old for `--monitorLibrary`;
   check `kiwix-serve --help` (VERIFY on install).
3. **Index and start.**
   ```bash
   scripts/library.sh index /srv/library
   # install the unit as in Storage on homebox step 5 (sets your user), then:
   sudo systemctl daemon-reload && sudo systemctl enable --now kiwix-serve
   curl -fsS http://127.0.0.1:8090/kiwix/ | head
   ```
4. **Publish at `/kiwix/`.**
   ```bash
   sudo tailscale serve --bg --set-path /kiwix http://127.0.0.1:8090/kiwix
   tailscale serve status
   curl -fsS https://<box>.<tailnet>.ts.net/kiwix/catalog/v2/entries?count=1 | head   # from another tailnet device
   ```
   Then open Forge > Library: it lists the books.
5. **Backups.** [Storage on homebox](#storage-on-homebox) steps 6 and 7.
6. **Away drive (later).** Monthly: `scripts/library.sh mirror /srv/library /media/<away>/library`, then
   `restic copy` the Forge repo onto it (never `rsync` a restic repo, see [backups.md](backups.md)).
   Store the drive away from the house.

New ZIMs: run `offline-library/fetch_library.py` into `/srv/library`, then `scripts/library.sh index`;
kiwix-serve picks up the new `library.xml` on its own (`--monitorLibrary`).

## Move kiwix-serve to `/kiwix` (F-40, D-76)

For a box that already serves the library at `/library/` (homebox since 2026-11-29). Forge's Library
page owns `/library` from M-44 on, so kiwix-serve moves to `/kiwix`. Do it with the deploy that brings
M-44; until then the page says the library is still on the old address. Forge itself needs no restart.

```bash
# 1. kiwix-serve answers under /kiwix (edits the installed unit in place, keeping your local paths)
sudo cp /etc/systemd/system/kiwix-serve.service /etc/systemd/system/kiwix-serve.service.bak-$(date +%F)
sudo sed -i 's#--urlRootLocation=/library#--urlRootLocation=/kiwix#' /etc/systemd/system/kiwix-serve.service
grep -n urlRootLocation /etc/systemd/system/kiwix-serve.service
sudo systemctl daemon-reload && sudo systemctl restart kiwix-serve
curl -fsS 'http://127.0.0.1:8090/kiwix/catalog/v2/entries?count=1' | head -3
# 2. Front door: add /kiwix, drop /library (so Forge gets it)
sudo tailscale serve --bg --set-path /kiwix http://127.0.0.1:8090/kiwix
sudo tailscale serve --set-path /library off
tailscale serve status
# 3. Check through the front door
TS=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
curl -fsS "https://$TS/kiwix/catalog/v2/entries?count=1" | head -3
curl -fsS -o /dev/null -w '%{http_code} %{content_type}\n' "https://$TS/library"
```
Works if: the `grep` shows `--urlRootLocation=/kiwix`; both `curl ... entries` lines print the start of an
XML feed (`<?xml` and `<feed`); `tailscale serve status` lists `/kiwix` and no `/library`; the last line
prints `200 text/html` (Forge's page). If `--set-path /library off` is refused, repeat it with the flags it
was added with (`sudo tailscale serve --https=443 --set-path=/library off`). Then open Forge > Library in a
browser: the books show, a search finds articles, and an article opens inside the page.

Undo: `sudo cp` the `.bak-<date>` unit back, `sudo systemctl daemon-reload && sudo systemctl restart
kiwix-serve`, `sudo tailscale serve --set-path /kiwix off`, and re-add
`sudo tailscale serve --bg --set-path /library http://127.0.0.1:8090/library`.

Notes for the Library page:
- Search covers one language at a time (kiwix-serve refuses a search across languages, D-78). English by
  default; a picker shows when the library has more than one language.
- The search names its books (`books.name=` repeated), the ones that hold only the picked language. A book
  tagged with several languages (e.g. `eng,fra,deu,...`) is left out and linked under the results, because
  `books.filter.lang=eng` would pick it too and kiwix-serve refuses the whole search (fix list 35). Searched
  from its own page, such a book answers with full text, or with title matches where kiwix-serve refuses it
  (kiwix-tools 3.5.0 refuses even a lone multi-language book).

Testing search against a real kiwix-serve (cloud or laptop; fix list 35):

```
mkdir -p /tmp/zims && cd /tmp/zims
# for each book: a folder with index.html, water.html and a 48x48 icon.png, then
zimwriterfs --welcome=index.html --illustration=icon.png --language=eng --title=T --description=D \
  --longDescription="A longer description" --creator=t --publisher=t --name=NAME DIR NAME.zim
# two eng books, one fra book, one --language=eng,fra,deu,nld,spa,ita,por,pol,ara,vie,kor
kiwix-serve --port=8090 --urlRootLocation=/kiwix *.zim &
cd ~/forge/packages/forge-sdk && KIWIX_TEST_URL=http://localhost:8090 npx vitest run src/api/library.live.test.ts
```
- `kiwix-serve --searchLimit` (max books in one search) is not set in this unit, so a search covers every
  book in the language. If it is ever set, kiwix-serve refuses bigger searches and the page shows its reason.
- Book sizes show only for books added to `library.xml` with a download URL; the others show their
  article count.

## Storage on homebox

Where everything lives now (drives, free space, one home per kind of thing, the rules for the
4 TB drive): [storage-layout.md](storage-layout.md). The steps below are the original 2026-11-22
set-up of `/srv` and `/mnt/storage`. Since 2026-12-08 the library's ZIMs live on the 4 TB drive
(`/mnt/storage/library`), not in `/srv/library`.

Forge files move without touching the database: `files.filepath` stores absolute paths, so the new
folder is bind-mounted at the old `storage_path`. Forge sees the same paths, and a drop-in makes
`forge.service` refuse to start if that mount is missing, so it can never write into an empty folder on
the system disk.

Run the steps in order, in one terminal (step 0 sets variables the later steps use). Each step ends
with a check; stop and ask if a check doesn't match.

**0. Read-only check and variables** (merge the PR first and `git pull` in the Forge checkout)

```bash
FORGE_USER=$(systemctl show forge -p User --value); FORGE_GROUP=$(id -gn "$FORGE_USER")
WD=$(systemctl show forge -p WorkingDirectory --value); FORGE_REPO=$(cd "$WD/../.." && pwd)
OLD=$(sudo grep -E '^storage_path=' /etc/forge/server.conf | cut -d= -f2-); [[ $OLD = /* ]] || OLD=$(cd "$WD" && realpath -m "$OLD")
echo "user=$FORGE_USER group=$FORGE_GROUP repo=$FORGE_REPO storage=$OLD"
lsblk -f /dev/nvme1n1 /dev/sdb; sudo ls -A /srv; sudo du -sh "$OLD"; df -h / ; modinfo ntfs3 | head -1
```
Expect: the 1 TB ext4 partition with no mount point, `/srv` empty (no output from `ls -A`), the 4 TB
`STORAGE` partition, and a `filename:` line for ntfs3. If `/srv` isn't empty, stop.

**1. Mount the 1 TB NVMe at `/srv`**

```bash
sudo cp /etc/fstab /etc/fstab.bak-$(date +%F)
NV=$(sudo blkid -s UUID -o value /dev/nvme1n1p1); echo "$NV"
echo "UUID=$NV /srv ext4 defaults,noatime,nofail,x-systemd.device-timeout=10s 0 2" | sudo tee -a /etc/fstab
sudo systemctl daemon-reload && sudo mount /srv && findmnt /srv && df -h /srv
```
Expect: `/srv` mounted from `nvme1n1p1`, about 870 GB free.

**2. Mount the 4 TB STORAGE drive at `/mnt/storage`**

```bash
ST=$(sudo blkid -s UUID -o value /dev/sdb2); echo "$ST"
findmnt -S UUID="$ST" && sudo umount /dev/sdb2   # only if the desktop auto-mounted it somewhere
sudo mkdir -p /mnt/storage
echo "UUID=$ST /mnt/storage ntfs3 uid=$(id -u "$FORGE_USER"),gid=$(id -g "$FORGE_USER"),umask=022,noatime,nofail,x-systemd.device-timeout=10s 0 0" | sudo tee -a /etc/fstab
sudo systemctl daemon-reload && sudo mount /mnt/storage && findmnt /mnt/storage && ls /mnt/storage | head
```
Expect: your personal folders listed. If the mount fails with "volume is dirty", Windows left it
hibernated (Fast Startup): boot Windows and shut down fully, or run `sudo ntfsfix -d /dev/sdb2` (from the
`ntfs-3g` package) and mount again. If `ntfs3` won't mount at all, `sudo apt install ntfs-3g` and change
`ntfs3` to `ntfs-3g` in that fstab line.

**3. Make the folders**

```bash
sudo mkdir -p /srv/forge/storage /srv/library /srv/models
sudo chown -R "$FORGE_USER:$FORGE_GROUP" /srv/forge /srv/library /srv/models
sudo -u "$FORGE_USER" mkdir -p /mnt/storage/forge-backup/library /mnt/storage/forge-backup/models
ls -ld /srv/* /mnt/storage/forge-backup
```
Only `forge-backup/` is new on the STORAGE drive; nothing else there changes.

**4. Move Forge's files to `/srv`** (Forge is down for the length of the copy)

```bash
sudo systemctl stop forge-backup.timer forge
sudo rsync -aHAX --info=progress2 "$OLD"/ /srv/forge/storage/
sudo rsync -aHAXc --dry-run --itemize-changes "$OLD"/ /srv/forge/storage/ | wc -l   # must print 0
sudo mv "$OLD" "$OLD.pre-srv" && sudo mkdir "$OLD" && sudo chown "$FORGE_USER:$FORGE_GROUP" "$OLD"
echo "/srv/forge/storage $OLD none bind,nofail,x-systemd.requires-mounts-for=/srv 0 0" | sudo tee -a /etc/fstab
sudo systemctl daemon-reload && sudo mount "$OLD" && findmnt "$OLD"
sudo mkdir -p /etc/systemd/system/forge.service.d
printf '[Unit]\nRequiresMountsFor=%s\n' "$OLD" | sudo tee /etc/systemd/system/forge.service.d/storage.conf
sudo systemctl daemon-reload && sudo systemctl start forge forge-backup.timer
curl -fsS http://127.0.0.1:8080/api/health
```
Expect: `0` from the checksum comparison, `findmnt` showing `/srv/forge/storage` at the old path, and a
healthy `/api/health`. Then open Forge and play a song and open a file. Keep `$OLD.pre-srv` for a week,
then `sudo rm -rf "$OLD.pre-srv"`.

**5. Put the library on `/srv/library`**

If `~/offline-library` exists on this PC:
```bash
sudo -u "$FORGE_USER" "$FORGE_REPO"/scripts/library.sh mirror ~/offline-library /srv/library
```
If it only exists on the other computer, copy it over first (for example
`rsync -rt <other-pc>:offline-library/ /srv/library/` over Tailscale), then
`"$FORGE_REPO"/scripts/library.sh verify /srv/library`. Expect `[library] N files OK`.
Then do the Setup steps 2 to 4 above (kiwix-tools, index, service, `/library` path), installing the unit
with your user:
```bash
sed -e "s/^User=.*/User=$FORGE_USER/" -e "s/^Group=.*/Group=$FORGE_GROUP/" \
  "$FORGE_REPO"/deploy/offline/kiwix-serve.service | sudo tee /etc/systemd/system/kiwix-serve.service >/dev/null
```

**6. Forge backups to the STORAGE drive** (a third restic repo, same password)

```bash
sudo bash -c 'set -a; . /etc/forge/backup.env; restic init -r /mnt/storage/forge-backup/restic'
echo 'FORGE_BACKUP_DRIVE_REPO=/mnt/storage/forge-backup/restic' | sudo tee -a /etc/forge/backup.env
sudo systemctl start forge-backup.service; systemctl status forge-backup.service --no-pager | tail -5
```
Expect: the service finishes with `status=0/SUCCESS` and the log lists the new repo. The live
`forge-backup.service` must run `$FORGE_REPO/scripts/backup.sh` from this checkout (`systemctl cat
forge-backup.service`), or the drive repo line is ignored.

**7. Nightly library + models copy, monthly checksum check**

```bash
for u in forge-mirror.service forge-mirror.timer forge-library-verify.service forge-library-verify.timer; do
  sed -e "s/^User=.*/User=$FORGE_USER/" -e "s/^Group=.*/Group=$FORGE_GROUP/" \
      -e "s#^Environment=FORGE_REPO=.*#Environment=FORGE_REPO=$FORGE_REPO#" \
      "$FORGE_REPO/deploy/offline/$u" | sudo tee /etc/systemd/system/$u >/dev/null
done
sudo systemctl daemon-reload && sudo systemctl enable --now forge-mirror.timer forge-library-verify.timer
sudo systemctl start forge-mirror.service; systemctl status forge-mirror.service --no-pager | tail -5
sudo systemctl start forge-library-verify.service; systemctl status forge-library-verify.service --no-pager | tail -3
```
Expect: both finish with `status=0/SUCCESS`, and `systemctl list-timers 'forge*'` shows
`forge-backup` (03:30), `forge-mirror` (04:30) and `forge-library-verify` (1st of the month).

**8. Reboot check**

```bash
sudo reboot
# after boot, re-run the first three lines of step 0, then:
findmnt /srv /mnt/storage; findmnt "$OLD"; systemctl is-active forge kiwix-serve
curl -fsS http://127.0.0.1:8080/api/health
```
If either drive is missing at boot, `nofail` lets the PC start anyway, and Forge stays stopped instead of
writing to the system disk.

**Undo** (before deleting `$OLD.pre-srv`): `sudo systemctl stop forge`, `sudo umount "$OLD"`,
`sudo rmdir "$OLD" && sudo mv "$OLD.pre-srv" "$OLD"`, `sudo rm /etc/systemd/system/forge.service.d/storage.conf`,
restore `/etc/fstab` from `/etc/fstab.bak-<date>`, `sudo systemctl daemon-reload && sudo systemctl start forge`.

## Outage drill

At home, unplug the router's WAN cable for 30 minutes.

- Box: `scripts/outage-drill.sh` (PASS/FAIL per check; exit 1 if anything failed).
- Phone with Tailscale on: open Forge at the `ts.net` address, log in, play music, open a file, open
  More > Library and an article; in a laptop browser open Library in the side menu, search, and open an article. Toggle Tailscale off and on and repeat (a restart with no internet).
- Laptop browser: same at the `ts.net` address.
- Phone Private DNS: set to Automatic; a named provider fails with no internet.
- Reboot the box with the WAN still out and run the box checks again.

Write the results in the design doc. A failure on the Tailscale steps means choosing a non-Tailscale home
path (option B2 or B3 in the design doc) before relying on offline mode.

## Not done yet

- Library results in the main Forge search bar and an Assistant library lookup (Q-57: both need a Forge
  server route to kiwix-serve).
- Local LLM assistant (separate work, standard runtime; not arc_os).
- Login gate on `/kiwix/`: kiwix-serve has no accounts; it is reachable only on the tailnet. The Forge
  Library page needs a Forge login.
