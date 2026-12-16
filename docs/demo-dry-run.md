# Demo dry run (15 minutes)

A rehearsal of the Forge demo, run once before the real thing. You need the laptop, the Galaxy
A54 with the Forge app, and the shared guest account from
[hosting-homebox.md, "Demo guest"](hosting-homebox.md#demo-guest-optional).

Run it as the real demo will go: **laptop signed in as you** (`michael`), **phone signed in as
`guest`**. Two different accounts let chat and notifications go from one device to the other.
At the demo, guests sign in as `guest` on their own devices.

Items marked **[VERIFY]** are UI steps not confirmed from the code or the docs. Check them during
the dry run and fix this page.

## Before the day

- [ ] Forge is up: `curl -s http://127.0.0.1:8080/api/health` on homebox says `"database":"connected"`.
- [ ] The guest exists and has music: run the *seed* block in [hosting-homebox.md](hosting-homebox.md#demo-guest-optional),
      keep the guest password it prints, and check the fetch summary says how many tracks were accepted.
- [ ] A backup ran last night, so System stats shows a fresh backup age:
      `systemctl status forge-backup.service --no-pager | tail -3`.
- [ ] The phone app is signed in as `guest` against `https://<TSNAME>`, notifications are allowed for
      Forge in Android settings, and battery saver is off for Forge.
- [ ] The laptop browser is signed in as you at `https://<TSNAME>`, sound on, volume set.
- [ ] Your dashboard has the Weather, Clock, Now playing, Quick notes and System stats widgets.
- [ ] Library: if kiwix is set up ([offline.md](offline.md), H8), the **Library** page in Forge lists the books. If
      not, leave that segment out.
- [ ] A photo on the phone to upload (anything that is fine to show).
- [ ] Phone and laptop charged; laptop on the same Wi-Fi as for the demo, or on a hotspot.

### Share the tailnet node with a guest

Guests reach Forge only through Tailscale. For each guest, ahead of time:

1. The guest installs Tailscale on their device and signs in with their own account.
2. You share homebox with them from the Tailscale admin console: **Machines → homebox →
   Share** (as in [hosting-homebox.md, H3](hosting-homebox.md#h3-reach-it-from-your-phone-and-laptop)).
   The exact share dialog (invite link or email) **[VERIFY]**.
3. The guest accepts the share, then opens `https://<TSNAME>` and signs in as `guest`.
   That the `ts.net` HTTPS name works for a shared-in user, as it does on your own devices **[VERIFY]**.

Do it with one friendly test person before the demo, not live.

## The run

Start a timer. Times are from the start.

### 0:00 to 1:30: log in on both devices

- Laptop: `https://<TSNAME>`, sign in as `michael` (already done; just show the dashboard).
- Phone: open the Forge app, sign in as `guest` with the password from the seed run.
- Say: "This is one PC at my place. Nothing here is on the public internet; you get in through
  Tailscale."

Check: both devices show their dashboard/home in under 10 seconds.

### 1:30 to 4:00: music, crossfade and the Deck

- Phone: **Music** tab, open the "Demo mix" playlist, play the first track.
- Laptop, as you: the guest's playlist is private, so play any of your own music, or sign the
  laptop in as `guest` for this segment if you have no music of your own.
- Laptop: **Settings → Crossfade**, set it to about 5 s, then skip a track in the player bar and
  let the two tracks blend.
- Laptop: open the **Forge Deck** from the player bar (or press **D**): visualizer and EQ.
  Close it with **D**.
- Phone: open the now-playing screen and show the Deck visualizer there **[VERIFY: where the
  toggle is]**.
- Mention: the music is CC BY, by Kevin MacLeod; credits are in `CREDITS.md` in the
  "Music CC BY" folder.

Check: crossfade is audible, the visualizer moves with the music on both devices.

### 4:00 to 5:30: upload a file from the phone

- Phone: **Files** tab, upload the photo you picked **[VERIFY: upload button and picker]**.
- Laptop: if signed in as `guest`, refresh **Files** and open the photo; otherwise just show the
  phone's list with the new file and its thumbnail.

Check: the upload finishes and a thumbnail appears.

### 5:30 to 7:30: chat, with a notification in the background

- Laptop (you): **Chat**, start a direct message with `guest` and send "Hello from the laptop".
- Phone: it arrives live in the **Chat** tab. Reply from the phone.
- Phone: press Home to put the app in the background.
- Laptop: send a second message.
- Phone: a notification arrives; tap it to open the chat.

Check: the background notification arrives within a few seconds. If it doesn't, check that
notifications are allowed for Forge and that `expo_access_token` is set (`FORGE_EXPO_TOKEN` in
`/etc/forge/forge.env`) **[VERIFY: whether pushes work without it]**.

Note for cleanup: a chat channel the guest *creates* stops `remove-guest.sh` from deleting the
account through the API (see the hosting doc). Starting the DM from your own account avoids that.

### 7:30 to 9:30: notes and projects

- Phone or laptop as `guest`: **Notes**: open "Things to try", tick an item; open "Shopping list".
- **Projects**: open "Forge demo": description, tags, public within Forge, so your own account
  sees it too (show it on the laptop under Projects).

Check: the tick on one device shows on the other after a refresh.

### 9:30 to 11:30: dashboard widgets

On the laptop dashboard:
- **Weather** and **Clock**.
- **Now playing**: shows what the laptop plays.
- **Quick notes**: type a line, it saves.
- **System stats**: CPU, memory, disk, and the **backup age** (last night's backup).

Check: weather loads (it needs internet on homebox), backup age is under a day.

### 11:30 to 13:00: phone Apps sheet and Projects

- Phone: **Apps** tab: the tiles (Notes, Photos, Calendar, Projects, Notifications, Calculator,
  Settings, Library).
- Tap **Projects**, open "Forge demo".

Check: the sheet opens and Projects lists "Forge demo".

### 13:00 to 14:00: Library (only if kiwix is set up)

- Laptop: sidebar **Library**. Phone: **Apps → Library**. The laptop opens the offline library
  as a Forge page (books, search, articles in the Forge colours); the phone still opens it in the browser
  until its Library screen ships (M-45).
- Say: "This works with the internet down; it's served from the drive in the PC."

Check: the library page opens, not "Library not set up".

### 14:00 to 15:00: the assistant, and wrap-up

- What to say: "A local assistant, running on this PC, is on the roadmap. It isn't in Forge yet."
  Don't show or promise features, models or dates.
- Wrap up: "Everything you saw lives on one PC at home, reached over Tailscale."

## After the dry run

- Note anything slow or broken, and every **[VERIFY]** you settled; fix this page.
- If you will reuse the guest for the real demo, leave it. Otherwise remove it with the
  *remove* block in [hosting-homebox.md](hosting-homebox.md#demo-guest-optional), and seed it
  again the day before.
