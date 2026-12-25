# Pager

An open-source, self-hostable unified messenger. One account, all your chats (WhatsApp, Signal, Telegram,
Instagram, Messenger, Discord, SMS/RCS…), running on your own Matrix server with bridges. Think Beeper, but yours.

**Status: beta.** It runs end to end on the author's own server with WhatsApp, Signal and Google Messages linked, end-to-end encryption
between your devices, and apps for Android, Linux, Windows and the web (macOS is configured but untested). Expect rough edges. Please read
the [disclaimer](#disclaimer) before you trust it with anything important.

## Install it (one command)
On a Linux machine with Docker (or Podman) and about 4 GB of memory free:
```bash
curl -fsSL https://raw.githubusercontent.com/Madmaxx636/pager/master/install.sh | bash
```
It asks how people will reach your server (home network, your own domain, or a free DuckDNS name), creates your administrator
account, and starts everything: WhatsApp, Signal, Google Messages, Messenger, Slack, X, Bluesky, LinkedIn, Google Voice and GroupMe, with
end-to-end encryption switched on. Instagram, Discord, IRC and (experimental) Microsoft Teams can be added; see `server/scripts/setup.sh`. The first time you sign in, the mascot walks you through it. After that, `pager status | logs | update | backup | doctor`.
Telegram needs your own key from my.telegram.org; see below.

## What's here
| Folder | What it is |
|---|---|
| `server/` | Synapse + Postgres + Caddy + mautrix bridges (docker compose) and a setup script |
| `api/` | Signup (invite codes) and in-app bridge login/contacts, proxied to the bridges' provisioning API |
| `app/` | The web client (React + TypeScript). Also the UI of the desktop app |
| `desktop/` | Linux and Windows desktop apps (Electron around the web client). A macOS build is configured but not yet tested |
| `android/` | Native Android app (Kotlin + Jetpack Compose) |

## Features
Both clients share the same sync engine design (the web one is a port of the Android one, with matching tests).

- **Inbox (modelled on Beeper's):** Inbox / Unread / Low priority / Archive tabs; pinned chats as a reorderable circle row; labels as folders;
  filters (Groups, DMs, Drafts, Unanswered, network); multi-select; snooze, remind me, mute (1h/8h/1 week/forever), drafts; swipe actions
  (Android); Minimal or Pro list style; archived chats return on a new message; muted and low-priority chats still notify for @mentions and
  replies; bridge-health banner when a login needs attention; Ctrl/Cmd+K command bar with searchable settings (web/desktop).
- **Conversation:** replies, edits, delete, **reactions with a full emoji picker and customizable quick reactions**, who-reacted, forward, copy,
  star, @mentions, jump to a date, your own saved replies, auto-download of photos and videos to a folder (phone and desktop), read ticks, typing indicators, "new messages" divider, date separators, infinite history, link previews,
  photos/video/files (videos play in the chat, GIF-style clips loop by themselves), **voice messages**, location, **polls**, **GIF search** (your own GIPHY or KLIPY key; Tenor shut its API down), several GIFs per message, **stickers** (your pack, room packs),
  **contact cards**, formatted text (markdown out, HTML in), large emoji, search with photo/video/link/file filters, scheduled send
  (Synapse delayed events). The + menu offers Photos, Camera, GIF, Stickers, Emoji, File, Poll, Contact and Location.
- **App looks:** besides your own colours, three whole looks (colours, bubbles, type, header, message field and motion): **iPhone Messages**,
  **Hangouts (classic)** and **Google Messages**. Drawn fresh in their style, with no artwork from the originals. Android gets the colours, bubbles,
  type and motion; the full layout is on web and desktop. Desktop also has operating-system styles (Windows, Mac, KDE, GNOME).
- **Reactions:** a searchable emoji picker (names and keywords for every emoji) with big, clear reactions.
- **E-ink mode (Android):** black and white, no animation, thicker lines, outline emoji, and a Darkness slider up to "Heavy black".
- **Low data / Low-end modes:** stop automatic downloads and previews on a limited connection; drop only the heavy effects (blur, full-screen
  effects, endless animations, GIF autoplay) on an older computer.
- **Your own touches:** a custom alert sound, app icon choices, more greetings, "Get attention" (a nudge, a ring or a full-screen picture between
  Pager users; an alert, not a real call).
- **Alerts for you:** a notification when an account (say Google Messages) loses its login; admins also hear when the weekly bridge update
  changes something.
- **Admin:** accounts, bridges (restart, stop, log, settings, **restart on a timer**), signups. The server keeps itself current: nightly
  maintenance (`server/scripts/maintenance.sh --install`) installs newer bridge versions with rollback if one won't start, takes backups, and cleans up; see DEPLOY.md.
- **Accounts:** sign-up and bridge login (QR codes, codes, forms) happen inside the app: no bot chats, no console. Start new chats by contact
  search or phone number.
- **Settings (searchable):** theme (light/dark/AMOLED, 7 accents + Material You on Android), text size, bubble style, wallpapers, avatar
  shape, time format, density, inbox style, default tab, sort order, swipe actions (Android), message grouping, mark-read behavior, enter-to-send,
  markdown, reading and privacy options, auto-download, notification scope/previews/sound/quiet hours/per-network, per-network visibility,
  labels, stickers and GIF key, app lock + hide-in-recents (Android), rebindable keyboard shortcuts (web/desktop), settings backup/restore,
  developer mode.
- **Android extras:** conversation-style notifications with Reply / Mark-read buttons, share-to-Pager, camera, biometric lock,
  boot-safe reminders, foreground sync service.
- **Desktop extras:** tray icon, native notifications, unread badge, close-to-tray, launch at login.

Not possible through bridges (the networks don't expose them): real voice/video calls, disappearing-message timers. Contact
merging across networks and pinned messages are not built.
Not built yet: iOS, push through Google/UnifiedPush, cross-signing and device verification (encrypted chats use a recovery key instead).

See [DEPLOY.md](DEPLOY.md) for a full server walkthrough.

## Run your own server (by hand)
The installer does the following for you. Requires Docker (or rootless Podman with `docker-compose`) and, for a real deployment, a domain pointing at the host.
```bash
(cd app && npm ci && npm run build)
cd server
./scripts/setup.sh
docker compose up -d --build
```
Open `https://your-domain/`, sign up with the invite code printed by setup, then connect accounts from the app.

- Bridges on by default: WhatsApp, Signal, Google Messages, Messenger, Slack, X (Twitter) DMs, Bluesky, LinkedIn, GroupMe, Instagram (through the
  Meta bridge; experimental, Meta can restrict accounts that use bridges), Google Voice and Microsoft Teams (experimental: personal accounts only;
  built from source on first setup, there is no published image). Opt-in (add to `server/.env`, then re-run `setup.sh`): Telegram
  (`TELEGRAM_API_ID` + `TELEGRAM_API_HASH` from https://my.telegram.org), Discord (`ENABLE_DISCORD=1`; it is a legacy bridge whose login API
  doesn't match, so log in through its bot chat) and IRC through Heisenbridge (`HEISENBRIDGE_OWNER=@you:your.domain`; it has no connect screen:
  message `@heisenbridge` and tell it which networks to join). iMessage needs a Mac and isn't included.
- Every bridge gets the same defaults (`scripts/defaults.sh`): up to 2,000 messages of history per new chat, read and delivery state,
  and typing in both directions, plus double puppeting (`scripts/double-puppet.sh`) so messages you send from your phone show as sent by you.
- **Admin:** sign up with the *admin* code that `setup.sh` prints to create an administrator, or run `scripts/make-admin.sh yourname`
  for an existing account. Admins get Settings → Admin: signups and the invite code, bridge health, and every profile (connected apps,
  admin rights, password reset, delete).
- Settings belong to one device (found by its name), so two phones or browsers never share them. They are saved in your Matrix account.
- For a local test with a hostname like `localhost` (or an IP), `setup.sh` serves plain HTTP on port 8080 (set `PAGER_ADDRESS` /
  `HTTP_PORT` to change it). Rootless Podman: `ln -s $(which podman) ~/.local/bin/docker`, `systemctl --user enable --now podman.socket`,
  and `export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/podman/podman.sock`. To wipe data, use `podman unshare rm -rf server/data`.
- `setup.sh` also turns on link previews and scheduled messages in Synapse. On an existing install, add these to `homeserver.yaml` yourself
  (`url_preview_enabled`, `url_preview_ip_range_blacklist`, `max_event_delay_duration`, `experimental_features.msc4140_enabled`).
- WhatsApp, Instagram and similar networks don't officially support third-party clients; use at your own risk.

## Get the apps
**Web:** served by your server at `https://your-domain/` (installable on phones: Add to Home Screen).

**Linux desktop:**
```bash
cd desktop && npm ci && npm run dist      # → release/Pager-<version>.AppImage and pager-desktop_<version>_amd64.deb
```
Enter your server address on the sign-in screen. (`npm start` runs it from source after `npm run web`.)

**Android** (JDK 17+ with `javac`, Android SDK in `android/local.properties`):
```bash
cd android
./gradlew :app:testDebugUnitTest :app:assembleDebug       # debug build is slow: Compose debug builds always are
./gradlew :app:assembleRelease -PdebugSign                # fast local trial build (signed with the debug key, allows http://)
```
Use a release build for any real use: it is ~4× smoother. Real releases need your own signing key and require HTTPS.

## Develop without Docker
```bash
cd app && npm ci
node dev/mock-server.mjs &                 # fake Matrix + bridges on :8008 (also reachable from a phone on your Wi-Fi)
PAGER_SERVER=http://localhost:8008 npm run dev
npm test                                   # sync-engine tests
cd ../api && npm ci && npm test            # API tests
cd ../android && ./gradlew :app:testDebugUnitTest
```
The mock accepts any username and password.

## Notes
- The login token is kept in app-private storage on Android and in the browser's localStorage on web/desktop (not encrypted at rest).
- Scheduled send needs a Synapse with delayed events (MSC4140); if it isn't available the app says so.
- Pager does not copy anyone's branding or assets; the name, logo and UI are original.

## License
AGPL-3.0. See [LICENSE](LICENSE). If you run a modified Pager as a service for others, you must share your changes.

## Disclaimer
- **Not affiliated.** Pager is an independent project. It is not made, endorsed or supported by Beeper, WhatsApp, Meta, Signal, Google,
  Microsoft (GroupMe), Slack, X, Bluesky, LinkedIn, Telegram or Discord. Those names belong to their owners.
- **Unofficial connections.** Most bridges log in to those services the way a linked device would, which their terms may not allow.
  A service can restrict or ban an account that uses an unofficial client. Use accounts you can afford to lose access to.
- **No warranty.** It is provided as is, under the AGPL-3.0 licence. Keep your own backups (`pager backup`) and your recovery key.
- **What encryption does and doesn't do.** Messages between your Pager devices are end-to-end encrypted. A bridge must read a message to
  pass it to another network, so protection on the bridged leg is only as strong as that network, and GroupMe pages are not
  encrypted end to end. See [SECURITY.md](SECURITY.md).

See also: [PRIVACY.md](PRIVACY.md), [CONTRIBUTING.md](CONTRIBUTING.md), [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
