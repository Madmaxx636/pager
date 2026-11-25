# Security

## Reporting a problem
Please report security problems privately, using GitHub's "Report a vulnerability" button on the repository's Security tab, not in a public
issue. Include what you did, what happened, and the version (Settings → About). This is a spare-time project: I will answer as soon as I can.

## How Pager protects your messages
- **Between your devices:** Pager uses Matrix's end-to-end encryption (Olm and Megolm, from the matrix-rust-sdk). Each device has its own
  keys, made on that device. Your server stores only encrypted text for encrypted pages.
- **Recovery key:** your message keys are backed up to your server, encrypted so that only your recovery key opens them. Pager cannot
  recover a lost key. Without it, a new device cannot read older encrypted messages. Save it somewhere safe when the app first asks.
- **Bridges:** to pass a message to WhatsApp, Signal and the rest, a bridge on your server must read it. Bridged pages are encrypted
  between your devices and the bridge, and the bridge's own data (logins, keys, its database) can live in an encrypted vault on your
  server's disk (`server/scripts/vault-setup.sh`). GroupMe pages are not encrypted end to end.
- **Your server:** whoever controls your server and its disk can read what the bridges can read, and can read account details and who
  talks to whom (Synapse's database is not in the vault). Protect the machine, keep it updated, and keep `/etc/pager/vault.key` backed up.
- **Updates:** the desktop apps (Linux and Windows) and, from 0.6.34, the Android app only use update information that is signed with the project's
  release key, and every download is checked against the checksum in that information. Android also only installs an update signed with the same key as the
  installed app. (Before 0.6.34 the phone did not check the information's signature, and with the public debug key in use the "same key" check alone keeps nobody out.)
- **The web app's server:** the web app is sent with a Content-Security-Policy (only its own scripts and WebAssembly may run; nothing can be embedded as a plug-in or framed by
  another site) and a Permissions-Policy. Message text is never inserted as HTML: only links to http, https, mailto and tel are made, and message HTML is reduced to a short list of
  safe tags. The files that hold secrets on the server (`.env`, `homeserver.yaml`, every app's registration, the admin page's settings) are readable only by you.
- **Verifying the Android app:** the published Android builds are currently signed with the standard Android *debug* key (certificate SHA-256
  `09:BF:62:A3:48:AF:DA:14:C4:6C:26:09:8E:2C:C1:C3:C1:3C:67:74:EE:68:84:32:56:52:77:A3:67:04:F6:F8`; check with
  `apksigner verify --print-certs pager-android-*.apk`). That key is public knowledge, so it does not prove who made the app: check the SHA-256
  checksum in the GitHub release text instead. A real release key exists and will be used from 1.0 (see `docs/1.0-checklist.md`, B1).

## What is not protected or not done yet
- Phone keys and the sign-in token are kept in the app's private storage without an extra passphrase of their own (Android encrypts that storage and other apps cannot read it, but a rooted or unlocked phone can).
- The admin page's bridge controls (start, stop, restart, logs) work through the Docker socket that is mounted into the API container (`scripts/enable-admin-control.sh`). Only signed-in admins
  can reach them and they can only name your own bridges, but a flaw in the API that let someone run code there would reach the whole machine. Leave the controls off (do not run that script) if you do not need them.
- No device verification or cross-signing: a new device is trusted through the recovery key, not by comparing codes.
- No protection against a compromised device, malware, or someone who knows your recovery key.
- Unofficial bridges can break or leak if the other service changes how it works.
- This has not had an independent security review.
