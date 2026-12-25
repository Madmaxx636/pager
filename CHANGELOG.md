# Changelog

What changed for the people using Pager, newest first. The phone, desktop and native apps are released separately and only when something in them changed, so their version numbers differ; each entry says which apps it is for. Checksums (SHA-256) for every file are listed in the GitHub release called "updates", next to the files.

Versions before 0.5.84 are in the git history.

## 0.6.41 (phone, desktop, web, server)

A slimming release: nothing new to learn, less to download and store.

- **Phone:** the normal download is about 20 MB instead of 34. It now carries the code for 64-bit phones only; 32-bit phones already have their own file, which the app picks by itself when updating. Unused encryption tables and a preview library are gone too.
- **Desktop:** the installers ship only the English interface files of the engine underneath, not about fifty languages.
- **Web:** the app is compressed once when the server builds it instead of for every visitor, and browsers now keep its unchanged files, so it opens faster after the first time. The QR code maker loads only when a code is shown. Existing servers: run `pager update` (or restart Caddy) once for this.
- **Server:** removes the build tools' files after building the web app, and keeps the current and previous installer of each app instead of three.
- **Code:** 53 unused imports and some unused styles removed.

## 0.6.40 (phone, desktop, web)

- **Auto-download photos and videos (phone, desktop):** Settings → Pages on the desktop, Settings → Chat behaviour → Media & links on the phone. Pick a folder once and every new photo and video others send is saved there, named by date and page. It starts from the moment you switch it on, skips your own and stickers, waits for Wi-Fi if media is set to Wi-Fi only, and pauses in Low data. Saved files are ordinary unencrypted files, also those from encrypted pages. Not in the web app.
- **Send stays on screen (desktop, web):** with many pictures waiting to be sent in a small window, the message box grew wider than the window and pushed Send off the edge. The pictures now scroll inside the box.
- **Calls (phone, desktop, web):** the "Open in WhatsApp / Signal / Messenger" entries are gone. Pager cannot place those calls (the bridges carry messages only), and opening the other app did not work reliably. The call button now makes an ordinary phone call when the person's number is known, so it shows on phones and not on computers.
- **Memory (phone, desktop, web):** the phone now gives memory back when Android asks (ready pictures, and in the background the older messages of pages you are not on), and no longer trims the page you are reading. In Low-end mode it keeps half as many pictures ready and decodes photos with half the memory per pixel. Desktop and web drop pictures that are not on screen when memory is short, and keep half as many in Low-end mode.
- **Jump to a date (phone, desktop, web):** tap a day label in a page, or Page info → Jump to a date, and pick a day. The app loads back that far and shows the first message of that day. It can be stopped while it loads.
- **Saved replies (phone, desktop, web):** + → Saved replies lists your own ready-made answers; tap one to put it in the message box, and "Edit list" changes them. On the phone it is the same list the car's quick replies use.
- **"Load this page's full history" after a trim (phone, desktop, web):** on a page that had been cut back to save memory, it started reading again from the newest message. It now carries on from the oldest one showing, 200 messages at a time.
- **Housekeeping:** desktop moves to Electron 44.13.3 (32-bit Windows to 43.10.1) and the web libraries to their newest minor versions, which closes a reported fault in the build tool (Vite's development server).

## 0.6.39 (desktop, web, phone)

From the 12-08 to 12-10 logs.

- **Pictures keep their size (desktop, web):** a picture whose message gave no size, or the wrong one (a phone photo stored on its side), got a guessed box that changed size the moment the picture loaded. The list moved by 50 to 300 px, and did it again every time the chat was opened (seen 20 times on Windows on 12-10). The app now remembers the real size of each picture it has shown (the newest 4000), so the box is right from the start after the first time.
- **Saving keys to a replaced backup stops (desktop, web):** after another device made a new recovery backup, the desktop kept trying to save to the old one every ten minutes ("Wrong room_keys version", 48 times in the Windows log). It now stops until the new recovery key is entered, which Settings already asks for. The phone had this fix in 0.6.38.
- **Phone:** after that refusal, the phone gave up only after 20 more tries in the same round. It now stops at the first one.

## 0.6.38 (phone, desktop, web)

- **Merged pages no longer look like half the conversation is missing (phone, desktop, web):** when one person's chats on two networks are shown as one page, each chat is loaded back to its own point, and one often reached days further back than the other. The page showed that stretch anyway, so it read like a conversation with gaps, and the missing messages then arrived in the middle of what you were reading when you scrolled up. A merged page now shows only the stretch that every chat in it has loaded, and the older part appears as soon as the other chats have caught up.
- **The open page is no longer cut back while Pager sits in the tray (desktop):** every 20 seconds in the tray the app cut the page on screen to its newest 20 messages, and the page loaded them straight back, so it read the same history over and over (the desktop log on 12-04 shows it for minutes at a time). The page you came back to could be halfway through being rebuilt. The page on screen now keeps its messages in the tray; the other chats are still trimmed, and a real memory shortage still trims it too.
- **The page is no longer reloaded when the computer wakes up (desktop):** the shell reloads a page that has said nothing for 45 seconds. After the computer slept, that check ran before the page had a moment to answer and took the gap for a stuck page, so a healthy page was reloaded on waking (four times on 12-04 in the Linux log), and whatever you were doing on it went with it. A check that itself ran late now counts as sleep, and so does the system's own "resumed" signal.
- **The page you are reading no longer shifts twice a minute (desktop, web):** with Low-end device mode on, a chat keeps 120 messages. Every new message took the open page one over, and the trim that runs every 30 seconds cut its oldest message each time, which moved the page (the many "list shrank under you ... -1 msg" lines in the log). The page on screen is now left alone and trimmed after you leave it, and other chats are trimmed only once they are 20 over.
- **The phone stops saving to a key backup that was replaced (phone):** when another device makes a new recovery key, the server refuses saves to the old backup with "Wrong room_keys version". The phone tried again every ten minutes for days. It now stops after the first refusal, notes it once, and starts again when you enter the new recovery key (Settings already asks for it: "Your recovery key was changed").
- **Messages that are not normal encrypted messages are named as such on the phone (phone):** a few bridged messages are marked encrypted but carry no key session, so no key can ever open them. The phone filed them as "the key is here but does not fit", which looked like a fault in the phone's keys. It now says what the desktop app says: "it has no key session, so it is not a normal encrypted message".
- **A video or GIF without a preview picture shows its first frame (phone, desktop, web):** bridges often send GIFs and short clips without one, so they showed as a black box with a play button. For GIFs and clips up to 8 MB, Pager now uses the clip's own first frame. Outside Low-end device mode GIFs play by themselves as before; in Low-end mode they stay still until tapped.

## 0.6.37 (phone, desktop, web)

- **Voice messages to Signal and WhatsApp work again (phone, desktop, web):** both apps sent a voice message as an m4a file (the desktop app and the phone record AAC in an MP4 container). The Signal bridge was updated on 2026-11-27 and its list of what it takes as a voice message is now only AAC and Ogg/Opus, so it turned the m4a away with "unsupported media type" and Pager showed "Didn't reach Signal: it doesn't accept that kind of file". (The WhatsApp bridge takes only Ogg/Opus voice notes too.) The desktop and web apps now turn the recording into Ogg/Opus before sending (decode, encode with the browser's own Opus encoder), the same way they already did for WebM; the phone records Ogg/Opus directly on Android 10 and later (older phones keep sending m4a). The file type is written as `audio/ogg; codecs=opus`, which is spelled the way both bridges list it. Checked: the desktop app's own converter turns a real m4a into a valid Ogg/Opus file with its length and waveform.

## 0.6.36 (desktop)

- **Linux: the app no longer slows down and cuts your chats back (desktop):** the desktop app measured its memory by adding up what each of its processes shows, which counts the memory they share (the engine and the system libraries) once per process. On Linux that came to 800 to 1000 MB for an app that really holds about 500, so it sat in its "high" memory level most of the day: it cut every page back to 40 messages over and over and forced a full clean-up of the page's memory every 20 seconds, which is what made typing, sounds and animations lag. It now counts each shared piece once (Linux only; Windows measured it right already) and the forced clean-up runs at most every 3 minutes, and only when memory really is tight.

## 0.6.35 (desktop, web, server)

From an audit of the desktop app: what it costs while it only sits there, how it starts, and how it saves its chats. Measured with the real desktop app against a test server with months of chat history (`e2e/perf.mjs`).

- **The desktop app no longer uses CPU while it is minimised or in the tray:** the little animated characters (the mascot) kept animating forever, and the desktop app draws without the graphics card by default, so each frame cost real processor time even when nobody could see it. Minimised it used 12 to 17 percent of a processor; it now uses about 1 percent, and about 3 percent in the tray (the rest is the app still receiving your messages). The animations also pause when the window is in front but you have not touched it for 30 seconds, and start again when you do. Normal use looks the same.
- **Saving the chats no longer stops the page:** the saved copy that shows your chats at once on the next start was one big record, written again in full after every burst of messages: 75 to 500 ms of a frozen page once an account has a few hundred chats. It is now one record per chat plus an index, and a save writes only the chats that changed. A copy saved by an older version is read once and then converted. The start from the saved copy was checked with the server unreachable: the list shows in about half a second.
- **A failed save of the chats is noted in the activity trail** and tried again with the next change, instead of being silent.
- **Desktop: a notification that nobody clicked or closed is let go after half an hour** (the app held on to every one of them until it was closed).
- **Smaller:** the accounts window is part of the main page file instead of a half-lazy download the build warned about; the web server no longer sends a `bluetooth` entry in its Permissions-Policy header that Chrome and Electron do not know (it logged a warning on every page load). The server's web settings need a reload for this one; the web app and API arrive by the server's own updater.

## 0.6.34 (phone, desktop, web, server)

From a full audit of the code and the server on 2026-11-20. What it found that mattered, and what was done.

**Phone**

- **Encrypted messages that arrived after you signed in could not be opened (phone):** the phone handed the encryption library the keys that come with each update in the wrong shape. The library accepts that shape only while the list is empty. With a key in it, it read the first key as the whole list, refused all of them, and the server never sends a key twice. That is the "Serialization: invalid type: map, expected a sequence" in the phone's log (856 times between 11-03 and 11-24; every one of the key messages is of the type `m.room.encrypted`, the encrypted room keys) and every "the key never arrived" since the phone's encryption was added on 2026-10-09. Chats that were not encrypted were not affected, and neither were the desktop and web apps, which give the library its keys the way it wants them. Reproduced in an Android emulator with a second, real encrypting device: the old version logs exactly that and shows "No messages yet", and this version opens the chat, an earlier chat the old version had failed on too, and sending from the phone works. Messages already stuck may open after you update (it depends on whether the server still holds their keys); new ones will open as they should.
- **The phone now checks that its update information is signed (phone):** the list of updates (`latest.json`) must carry a signature made with the project's release key, the same check the desktop apps already made. Before, the phone only checked the downloaded file against the checksum written in that list, and that the file was signed with the same key as the installed app. The published phone apps carry the standard Android debug key, which anyone can sign with, so anyone who could put a file on the update page of GitHub or of your server could have had your phone offer it, and installing it only needed a tap. Your phone takes this update the old way, once; every later one is checked. (If an update is ever refused for this reason, the update screen says so.) Tried in the emulator: a forged update list (version 9.9.9, signature that does not match) was offered by the old version and ignored by this one, and the real release on GitHub still checks out.

**Phone, desktop and web**

- **A lost connection is no longer filed as a problem:** the phone's problem list held 119 entries like "Unable to resolve host", and the desktop log the same with "Failed to fetch". All of them were the home router restarting at 05:00 every morning (the server's network cable shows the link going down at 05:00:31 and back a minute or so later; the phone and the server both lose DNS then). They are noted in the activity trail now ("no connection ... trying again", then "working again"), and only an outage of 15 minutes or more becomes a problem, so real errors, like the encryption one above, are no longer buried. A server error (HTTP 500 and up), a certificate that does not check out and anything else that is not a lost connection are still problems.

**Server** (the web app and API arrive by the server's own updater; the web server settings by a reload)

- **The server's own copy had stopped updating:** the web app on the server, the page people open in a browser, was stuck on 0.6.19 from 11-14 until today. A file copied onto the server by hand made its automatic updater refuse to update, and it only said so in its own log. It now names the files in that log, and the nightly upkeep reports it where Admin > Logs shows it.
- **The nightly upkeep said "caddy updated" every night when nothing was:** it compared two kinds of image id that never match. It now asks Docker Compose whether the container really is out of date.
- **Visitors' real addresses now reach Synapse:** every visitor looked like the Docker gateway to Synapse, so its limit on login attempts was one limit for everybody (five wrong tries from anywhere could keep everyone else from signing in), and the Admin page showed no real addresses. Caddy now passes on the address its front server gives it.
- **The web app is sent with a Content-Security-Policy and a Permissions-Policy:** only the app's own scripts (and WebAssembly, which the encryption library is) may run, nothing can be embedded as a plug-in or framed by another site. The end-to-end tests now run the app under exactly that policy and fail if the browser blocks anything.
- **Files with secrets are readable only by you:** `.env`, `homeserver.yaml`, one bridge's registration and the admin page's settings (which hold the invite code) could be read by any other account on the machine. Setup now sets this every time it runs.
- **API:** an address that hid a slash or a "go up a folder" in a percent code is refused before it reaches a bridge; the signup codes are compared in a way that does not depend on how much of them matches; a bridge that answers with a plain page instead of data gives a clear 502 instead of an internal error.
- **Bridge logs are kept** across bridge updates (`data/bridge-logs/`, saved every five minutes), and `__pycache__` and the `data` link no longer show up as changes in `git status` on a server.

## 0.6.33 (desktop, web)

For "notifications stopped showing on Windows but still show on Linux". I could not find the cause in the Windows log, so this version records what happens to each alert, to find it next time.

- **The log says what became of each alert (desktop, web):** Settings > Advanced > Logs now has a line for every message that could have alerted: a pop-up was sent, or why there was none (the message could not be read yet, your notification settings said no, you were in the app and active). On the desktop app the shell log also says when Windows reports that it cannot show notifications, when a pop-up fails (with the system's reason), and when one is shown. None of these lines contain message text or names.

## 0.6.32 (desktop, web)

From the Windows log you sent. The shell showed the app flipping between "ok" and "high" memory every minute or so, all day, and each time the page let go of old messages ("let go of 88 older messages ... memory high; kept 40") and then had to fetch them again.

- **The memory limits were set below what the app holds when idle (desktop):** an idle Pager on Windows holds about 300 MB (the main process, the graphics process and the page), and "high" started at 300 MB, so it was crossed constantly. The limits are now 700 MB (give back what it can) and 1000 MB (give back hard), and a level is only left once memory is 80 MB below it, so a number hovering at a limit no longer flips it back and forth. A window in the tray still keeps next to nothing.
- **Merged pages lost history under you (desktop):** when one person's chats on two networks are shown as one page, only one of the chats counted as "the page on screen". Memory squeezes cut the other to 40 messages while you were reading, so the page shrank by thousands of pixels in one go (the "list shrank under you ... by 10970px" lines). All the chats that make up the open page are now treated as on screen. The same goes for the page you are reading higher up.
- **Clearer log line for messages that can never be read:** seven old messages show "6:" with no key session in the encryption log. They are not normal encrypted messages, so the line now says so instead of looking like a missing key.

## 0.6.31 (desktop, web, phone)

- **A reaction counts as an unread (desktop, web, phone):** when someone reacts to a message of yours, that page now gets +1 on its number in the list and on its pin, the same as a new message would. In a one-to-one chat any reaction counts, and in a group only reactions to your own messages do (the same rule the reaction notification already uses). The number goes away when you read the page, here or on another device. It is kept apart from the server's own count, so the "new messages" line inside a chat stays where it was. Mark as read, Mark all as read, the Unread tab and the app badge all include reactions now.
- **Google Messages sign-in steps:** they now say to use a private window and to close it without signing out of Google, since signing out ends the login that was just copied.

## 0.6.30 (phone)

Found by running the phone app in an emulator for the first time (sign-in, first-run recovery key, e-ink settings all worked).

- **Fixed: "Quick refresh now" and "Deep refresh now" did nothing** unless a Screen clean or Deep refresh mode was also switched on. They now work whenever E-ink mode is on.

## 0.6.29 (phone)

For the phone log full of "decrypting: Serialization: invalid type: map, expected a sequence" followed by "the key never arrived". The phone's encryption library was refusing a batch of incoming key messages, and because the batch is only sent once, every key in it was lost with the one it choked on.

- **One unreadable key message no longer blocks the others:** if the library rejects a batch, the phone now hands the messages over one at a time, so the good keys still go in.
- **The log names the culprit:** each skipped message is logged by type (never its content), so the next log shows what the library does not like.

## 0.6.28 (phone)

- **Brightness is now picture brightness, not the screen light:** the slider goes from -100 (darker) to +100 (lighter) and changes how light or dark the whole picture is, which is what you want on an e-ink screen with no light. It no longer touches the system screen light. Any brightness you set in 0.6.27 is reset to normal.

## 0.6.27 (phone)

E-ink mode gets brightness and contrast, and a second, deeper kind of screen refresh. All of it is under Settings, Appearance, Display, once E-ink mode is on.

- **Brightness:** a slider, from darker to lighter, for the picture itself (not the screen light), so it works on any e-ink screen. 0 is normal.
- **Contrast:** a slider that stretches every tone away from mid-gray, so light grays go white and dark grays go black. 0 is normal. It works on top of Darkness and Detail.
- **Deep refresh:** the existing Screen clean is a quick white flash. Deep refresh is black, then white, twice, which clears the ghosting a white flash leaves behind. Run it every few chats you open, every few minutes, or when the screen wakes or you come back to the app.
- **Refresh now:** two buttons, Quick refresh now and Deep refresh now, to clear the screen on demand.

## 0.6.26 (desktop, web, phone)

For "scrolling up goes from 11-11 straight to 11-2 with a lot missing in between". The messages were on the server (your busiest chat has 100 to 300 on every one of those days); the app just did not have them yet. After the app has been closed for days, the stretch it missed is filled in by asking for older messages 40 events at a time, one request after another, which over a slow or dropping connection to your server takes a long time, and meanwhile the newest part and the old saved part (11-2) sat next to each other with nothing between and no sign that anything was still coming.

- **Bigger pages (desktop, web, phone):** older messages are fetched 100 at a time (it was 40), and filling the stretch missed while the app was away 200 at a time, so the same amount takes a third or a fifth of the requests. A stretch is now filled for about 8,000 events before it is given up (it was 1,600), which covers a week of a busy chat.
- **A marker where messages are still coming (desktop, web, phone):** while that stretch is being filled, the page shows "Loading the messages in between…" exactly where the newest part meets the old saved part, instead of letting them meet as if nothing were missing. It goes away when the stretch is filled.
- **Keeping and saving more (desktop, web, phone):** each chat keeps 800 messages in memory and in the saved copy that opens instantly the next time (it was 300), and 120 are fetched when a page opens (it was 30). Low-end mode keeps its smaller numbers.
- **Loading ahead while you scroll (desktop, web, phone):** older messages are asked for when you are two screens from the top, not when you reach it, and keep coming while you are near it, so scrolling up does not run into the edge of what has been loaded.
- **Opening a page with "Open at first unread" on (desktop, web):** a leftover reset made the first batch of older messages count as opening the page a second time, which jumped to the "New messages" line wherever it had just been placed, thousands of pixels from the newest message. With bigger pages it showed; fixed.
- **For developers:** an end-to-end test that slows every page of older messages to 2.5 seconds, lets a pile of messages arrive, and checks that the marker appears at the right place, goes away, and that nothing is missing afterwards (`e2e/tests/history.spec.mjs`); and a scenario for being away while thousands of messages arrive (`node e2e/scenarios.mjs away`).

## 0.6.25 (desktop; web unchanged)

The cause of the page jumping, found in the log of 0.6.23 and 0.6.24 (thank you): every 20 seconds the log showed "list shrank under you at the bottom by about 1,000 pixels (-17 messages)", and 0.6.24 named the reason: "let go of 29 older messages of a page (memory hidden)".

- **The page no longer jumps every 20 seconds (desktop, Linux with Wayland most of all):** the desktop shell checks the app's memory every 20 seconds, and it decided the window was "hidden" by asking the system whether the window was visible or minimised. On Wayland (KDE, GNOME) the system cannot say when a window is covered, so a window in plain use was called hidden, and each time the open page was cut down to its newest 20 messages to save memory. The page then noticed it had few messages, loaded its history again, and 20 seconds later it was cut again: messages vanished and came back, and the page jumped, over and over. The shell now only calls the window hidden when it was really sent to the tray or minimised (it follows those events itself), and the page never cuts a chat you used in the last ten minutes, or one you are reading higher up, whatever the shell says.
- **Window in front (desktop):** whether the app counts as "in front" (which decides if messages are marked read as you read them, and whether you get a notification for them) used the same unreliable answer. It now follows the window's own hide, minimise and focus events.
- **The log (desktop):** the shell's log now says when its memory reading changes ("memory level hidden (… MB, in the tray)").
- **For developers:** `desktop/memorylevel.js` with tests, and `e2e/tests/memory.spec.mjs` (a window reported hidden while in use does not cut the page; a page really left alone is cut; one being read higher up is not). The first fails on 0.6.24 with the page cut from 92 messages to 60.

## 0.6.24 (desktop, web; phone gets the first change with its next build)

From the first log the jump recorder produced (thank you): at 17:38:30 the list "shrank by 6,871 pixels at the bottom", which is about a hundred messages vanishing from the page at once, preceded by history loading above you.

- **A second too-big update no longer throws away what you are looking at (desktop, web, phone):** when a lot arrives at once, the app keeps your history and fills the stretch in between in the background (0.6.20). If a *second* big update arrived before that was done, which a connection that keeps dropping makes likely (your log has 80 such drops), the page was started over, replacing everything on screen with only the newest few messages. It now keeps what came after the first stretch (what you were looking at) and lets go only of the older history, which is read again when you scroll up.
- **The log now says why history was let go (desktop, web):** whenever a page loses 20 or more loaded messages, Settings, Advanced, Logs says how many and why: memory ("memory high/critical", with "the page on screen" if it was the open one), "left alone for a while", or "an update started a page over". The jump line now also records the real size of the view and the list (it said "undefined" in the first log).
- **For developers:** tests for the second-update rule on both platforms (the phone's could not be run on the computer used for this release).

## 0.6.23 (desktop, web; phone gets these with its next build)

- **Mark as read when you reply or type (desktop, web, phone):** replying, clicking in the message box, or typing in it now marks the page as read, even if you have not scrolled to the newest message (before, with "Mark as read when" set to "I reach the newest message", a page you answered could stay unread). Keyboard focus alone does not count, only a click or typing, so opening a page does not mark it by itself. Switch it off in Settings, Pages: "Mark as read when I reply or type". (The phone does the same on tap, typing and sending; it could not be built or tried on the computer used for this release, and is checked when the next phone version is built.)
- **A recorder for jumps (desktop, web):** if the message list moves by itself, or gets shorter under you while you are at the bottom, a line is added to Settings, Advanced, Logs: by how many pixels, how big the view and the list were, whether you were at the bottom, and what kinds of elements the page had just added or removed. It never contains message text, names or keys. If the page still jumps for you, copy the log (Settings, Advanced, Logs, Copy) right after it happens and send it: it shows what the page did. The desktop shell also writes which display server (Wayland or X11) and desktop it runs under at start-up.
- **For developers:** the test bench can send through a real encrypting device (`BENCH_ENCRYPTED=1`, see `e2e/README.md`); all 37 situations are clean in an encrypted chat too, and the messages are really decrypted. Tests for marking as read and for the recorder.

## 0.6.22 (desktop, web)

Found with a new test bench: the real desktop app running against a test server, with a stand-in for a bridge sending every kind of traffic (all message kinds, replies, edits, deletions, reactions, typing, receipts, connection drops, the window going to the tray) while every painted frame of the message list is recorded.

- **Typing dots no longer move the page (desktop, web):** the dots used to sit in the list, so they pushed the page up when they appeared and pulled it back by a different amount when the message replaced them (12 to 52 pixels, every time the other person typed before sending). They now float just above the message box, outside the list, so the list does not change at all while someone types. The list keeps a little room at the bottom for them.
- **Videos with no thumbnail yet (desktop, web):** a video that arrived without a declared size, or before its thumbnail, was drawn as a thin 16 pixel strip, and jumped to full size (or shrank again when the next message arrived). It now has a proper box of its size from the start, like pictures do.
- **Changes inside the list are dealt with before the next frame (desktop, web):** a file turning into a player, an edit, a reaction, a message taken away: the list goes back to the bottom (or, reading higher up, the message you are reading stays put) in the same moment instead of a frame later, which showed as a small jump.
- **For developers:** the test bench (`e2e/bench.mjs`, see `e2e/README.md`), the bridge stand-in (`e2e/bridge-sim.mjs`), and tests for videos and typing in `e2e/tests/newmsg.spec.mjs`. Result of the bench on this version: 37 situations, none where a message you can see slides down; reading higher up, nothing moves.

## 0.6.21 (desktop, web; phone gets the typing change with its next build)

- **The page snapping up when a new message arrives (desktop, web):** a picture that arrives without a size (common from bridges) has no height until the browser has decoded it, so while it loaded its message collapsed to nothing and the page dropped about 200 pixels with it, then grew again: a snap up and back with every picture. A picture now keeps a box of the size it will take (worked out from its size when the message gives one, a 4 to 3 guess otherwise) until it has really loaded, and when it takes its real size the page goes back to the bottom before anything is drawn. Checked frame by frame: at the bottom the page now only moves down and never leaves the bottom; reading higher up, nothing moves at all.
- **Typing dots (desktop, web, phone):** someone's dots stayed for a moment after their message arrived and then vanished, pulling the page up with them. They now go with the message.
- **For developers:** `e2e/tests/newmsg.spec.mjs` checks every painted frame when a picture (with or without a size) or a typing person's message arrives, at the bottom and while reading higher up. It fails on 0.6.20 with "the page snapped up".

## 0.6.20 (phone, desktop, web)

Found by building a test server with months of chat history (about 7,000 messages in three chats, with pictures, videos, voice messages and music) and driving the desktop app through it.

- **Scrollback thrown away, and a jump to the bottom (desktop, web, phone):** when a lot arrived at once (the computer waking from sleep, a bridge delivering a burst, or only more than 20 events between two updates, which is easy in a busy chat), the app dropped everything it had loaded for that chat and put you at the newest message. Reading 800 messages back, you were suddenly at the bottom with 60 messages left. It now keeps what you had, adds the new messages, and fills the stretch in between in the background. What you are reading does not move. (Tried: 827 messages loaded and 40 arriving at once; 827 stayed, 867 after, the message being read did not move by a pixel.)
- **Reading position (desktop, web):** the page now remembers the message at the top of what you are reading and puts it back in the same place after anything changes above it: older messages loading, the stretch above being filled in, a picture or video finishing loading. Measured over 160 slow scroll steps through the picture-and-video stretch: before, the page moved on its own twice (up to 89 pixels); now never.
- **Opening a chat with many unread messages (desktop, web, phone):** with "Open at first unread" on and more unread messages than the app had loaded, the "New messages" line was put at the oldest loaded message and the page opened there, far from where the unread messages start, and then jumped to the bottom when you sent a message. Now the page opens at the newest message and stays there, the older messages load in the background, and the line appears where the unread messages really begin, without moving anything. (Opening a chat marks it read at once, so the page now remembers how many were unread at the moment it opened.)
- **Reading further back after a restart or after old history was let go (desktop, web, phone):** the app carried on from "now" and read the newest messages again (eight pages of them) before getting to anything older. It now carries on from exactly the oldest message it has. A page that adds nothing new no longer stops the loading.
- **For developers:** a test server with months of history (`node e2e/stack.mjs up && node e2e/stack.mjs history`, needs ffmpeg), scenarios that run the app against it and compare what it shows with what the server holds (`node e2e/scenarios.mjs asleep|restart|trim|burst|drift|unread|stall|send`), and end-to-end tests of the above (`e2e/tests/history.spec.mjs`). Tests on the phone for the same rules.

## 0.6.19 (phone, desktop, web)

- **Audio files to Signal (phone, desktop, web):** an audio file from a computer or phone (a `.m4a`, for instance, which browsers call `audio/x-m4a`) was turned back by the Signal bridge with "unsupported media type", and the message sat on "Sent" for ever. Signal takes only AAC, MP3, FLAC, MP4 and WAV audio. Pager now puts the usual alternative names right (`audio/x-m4a` goes as `audio/mp4`) and sends anything a network does not take as a plain file, which every network accepts. The same goes for pictures (HEIC, SVG) and videos (iPhone `.mov`) that the networks refuse. Voice messages are not affected, and a page that is only on Pager sends files as they were.
- **When a network turns a message back (phone, desktop, web):** the bridge says so, but Pager ignored it, so the message looked sent. It now shows "Didn't reach Signal: it doesn't accept that kind of file" under the message (the reason is the bridge's own, in plain words), and the note goes away if the network accepts it later.
- **For developers:** the same rules on every platform, with tests on each (`mediatype.ts`, `MediaKind.kt`), and an end-to-end test of the files and the note (`e2e/tests/media.spec.mjs`).

## 0.6.18 (phone, desktop, web)

- **Scroll twitch while typing (desktop, web):** each keystroke the message box measures itself by collapsing for an instant, which trimmed the page's scroll position by a few pixels without any lasting change of size, so nothing put it back. Growing from one line to two (or the first character you type) left the page a little off the bottom, with the newest message partly behind the box. The box now tells the page when it has settled, and the page goes back to the bottom before anything is drawn. Checked frame by frame: typing, wrapping, deleting, the reply bar, the attachment tray, sending, resizing the window, a message from someone else and the "typing" dots. While you are reading higher up, nothing moves at all.
- **Escape closes menus (desktop, web):** the menu on a message, the right-click menu on a page, and the account menus ignored Escape and could only be closed with the mouse.
- **Drafts (desktop, web):** a message you had typed was only saved half a second after your last key. Switching to another page inside that half second lost it. It is now saved the moment you leave. (The phone already did this.)
- **Open in new tab (desktop):** the message menu offered it for pictures but nothing happened, because the app only lets web, mail and map links out. It is hidden in the desktop app; Save is still there.
- **Clicking a notification after closing the window for good (desktop):** the window opened but not the page the notification was about, because the request was sent before the app had loaded. It now waits.
- **Welcome tour (desktop, web):** the typing effect kept redrawing the screen about 30 times a second after the words were all there. It stops now.
- **Fewer failed requests (phone, desktop, web):** the status check for the master password asked your server every time, and an account without one gets a "not found" each time. It now asks only when a recovery backup exists, and at most once a minute.
- **Screen readers (desktop, web):** the on/off switches and sliders in Settings had no names. They have now.
- **For developers:** end-to-end tests for everyday flows (formatted and awkward text, reply, edit, react, star, delete, drafts, search, shortcuts, pin, mute, archive, forward, several files, pasting a picture, dark mode) and a frame-by-frame check that the list never leaves the bottom or moves while you read (`e2e/tests/workflows*.spec.mjs`, `twitch.spec.mjs`). An exploratory walk that clicks everything on every screen is there too (`EXPLORE=1`, about 7 minutes).

## 0.6.17 (desktop, web)

- **Typing a long message (desktop, web):** as the message box grew with what you typed, the page above it was left behind and the newest message ended up under the box. The page took the resize for you scrolling up, and stopped following the bottom. Now only a scroll you cause (wheel, touch, keys, dragging the scroll bar) can turn that off, so growing the box, pictures loading and similar changes keep you at the bottom. The same reason made the page jump when you scrolled down and began typing.
- **For developers:** two end-to-end tests: a nine-line message typed at the bottom keeps the newest message in view (it failed before this fix, by 108 pixels), and typing after scrolling down does not move the page.

## 0.6.16 (phone, desktop, web)

- **Missing stretches of a conversation (desktop, web, phone):** scrolling up could reach a gap where half a day, or several days, were simply not there. When you scrolled up while the app was catching up after being away, or while it was letting go of old messages to save memory, a page of older messages that was already on its way was attached to the wrong end of the conversation, leaving a hole that nothing ever filled. A page that no longer fits is now dropped and asked for again.
- **Snap-scrolling (desktop, web):** when your own message was the newest in a conversation, any update to it (a delivery mark, a reaction, a sync) pulled the page back down to the bottom while you were reading above. And when older messages loaded, the page could be moved twice, once by the browser and once by Pager, so it jumped. Now the page follows only when you are at the bottom or have just sent something, and only Pager adjusts the position when older messages are added.
- **For developers:** an end-to-end test for reading above while your message is newest and for sending taking you to it (`e2e/tests/scroll.spec.mjs`). It passed before the fix too, because the test server doesn't send the delivery marks that trigger the snap, so it guards against regressions rather than proving this fix.

## 0.6.15 (phone, desktop, web)

- **Master password (phone, web, desktop):** lock a copy of your recovery key with a password you choose (Settings, Privacy, Encryption, Master password). From then on any device can get the key back with that password. On a new device the sign-in screen asks for the master password instead of the key, and your history comes back. A signed-in device can also show the key to copy or save (Settings, Privacy, Encryption, Show recovery key), asking for the master password first when one is set. Only a locked copy is stored on your server; the password must be at least 10 characters, and a long one (four or more random words) keeps it safe if someone ever copies that data. Making a new recovery key removes the master password, since it opened the old key.
- **Restoring from a file on a new device (phone, web, desktop):** the screen that asks for the recovery key now accepts the text file Pager saved the key in (pasted whole or picked as a file), and a key file made with "save keys to a file" plus its passphrase. Before, a key file restored the older messages but left this screen asking for the key without saying why: a key file switches the recovery backup on for nothing, so new messages never reach the device. The screen now says that, and tells you where to enter the key.
- **For developers:** the master password has the same format on every platform (PBKDF2-SHA256, 600,000 rounds, AES-256-GCM); a test checks that the phone opens a copy made by the web app. End-to-end tests for setting it, showing the key, a wrong password and a new device.

## Server (no app update needed), 6 November

- **Updates every night, by themselves:** the nightly maintenance now looks for newer bridge builds every night (it was weekly), so a fix from a bridge project is installed the next night. It also updates the web server (Caddy) and the database (Postgres, same major version) when their image has a newer build, each put back if it does not come up healthy, the database only after a backup less than 24 hours old. A new Synapse series (1.164 to 1.165) is installed once its build is 3 days old; a new major version is still left for you. `./scripts/maintenance.sh --dry-run` shows what it would do without changing anything.
- **The computer's own security updates were not running:** the updater was installed but its setting was 0, so 67 security updates had piled up. The nightly report now reads the real setting and warns in Admin > Logs when it is off. Switch it on with `sudo ./scripts/system-updates.sh --on` (on the server; it needs your password).
- **Signal photos:** Signal changed what its servers require when a bridge uploads an attachment (4 November), which made every photo fail with a 400. The Signal bridge was updated to the build with the fix.
- **Scripts for keeping your keys safe:** `scripts/keys-bundle.sh` puts the project's private keys in one passphrase-locked file to copy somewhere else; `scripts/pull-backups.sh` copies the server's newest backups to your computer (daily with `--install-timer`).

## 0.6.14 (phone, desktop, web)

- **Call button on merged pages (phone, web, desktop):** on a page that shows one person's chats on two networks together, the call button appeared or not depending on which of the chats was open (the one that spoke last decided, and a text-message chat has no way to call on its own). It now offers what all of the person's chats offer together. A contact with two numbers gets a dial option for each. On the phone, the contacts are read as they are now instead of as they were when the page first drew, and the phone's address book is asked for the chat's name directly.
- **Small windows (desktop, web):** at the smallest window size (360 wide) the page list was wider than the window, so the menu button, the times and the unread counts were cut off. Fixed.
- **Logs:** Chrome's harmless "ResizeObserver loop" notice was recorded as a problem in every session, in Settings > Advanced > Logs and in the desktop app's log file. It is now ignored.
- **Send later (desktop, web):** it is for text only, so it is greyed out while files are attached; the tooltip now says so. Sending files always puts the message box back to normal, even if something goes wrong while sending, and the picture previews are let go of. (Reported once on Linux: it stayed off after sending media with text. I could not reproduce it; if it happens again, tell me what was attached.)
- **For developers:** end-to-end tests for window sizes (every main screen at five sizes, in the browser and as the Linux desktop shell), the message box, and merged pages (`e2e/`).

## 0.6.13 (phone, desktop, web)

- **Entering your recovery key on a new device (phone, web, desktop):** the "Restored N message keys" confirmation disappeared the moment the restore finished (the restore itself worked). The screen now stays until you close it.
- **Reminder bar:** it now says "Enter your recovery key to read older messages and save this device's keys", since reading your history is what you want at that moment.
- **For developers:** end-to-end tests for the key flows: a message read live, its key backed up, a second device that shows it locked, a wrong key refused, the right key unlocking it, and signing out and back in as a new device (`e2e/tests/keys.spec.mjs`).

## 0.6.12 (phone, desktop, web)

- **Recovery key of a new account (phone, web, desktop):** the first-run screen made the account's recovery key and then closed itself at once, so the key was never shown. Making the key counts as "backed up", and that closed the screen. A new phone or computer could then not read the history, because nobody had the key. The screen now stays up, shows the key, and cannot be closed until you tick that you saved it; the welcome tour waits for it. **If you made your account on a version before this one and never saw a key, make a new one: Settings, Privacy, Encryption, Recovery key.** It replaces the hidden one, and from then on you hold the key.
- **Signing out warning:** it now says what to do when a backup already exists but this device has not entered its key (enter the key), instead of always saying to set one up.
- **For developers:** `e2e/` has end-to-end tests that run the real web app against a throwaway server with fake chats (see `e2e/README.md`).

## 0.6.11 (phone, desktop, web)

- **Signing out asks first (phone, web, desktop):** it says that signing out removes this device's message keys. If those keys are not backed up with a recovery key, it says so loudly: the messages in your encrypted pages would stay locked for good, even after you sign in again. Before, one tap signed you out and deleted the keys, with no warning.
- **Keys kept when the server ends a sign-in (phone):** when the server stops accepting the phone's sign-in (the device was removed, say), the phone signs out but no longer deletes its encryption keys. They are the only copy for messages that were never backed up. Signing out yourself still removes them, after the warning above.
- **A reminder about the recovery key (phone, web, desktop):** while this device's keys are not backed up, a bar at the top of the page list says so and takes you to the recovery key (or, when a backup already exists, asks you to enter it).

## 0.6.10 (phone, desktop, web)

- **Starting up (phone):** the saved copy of your chats was read on the main thread while the app started. On a slow phone with a lot of chats that could hold the start up long enough for Android to stop the background service ("did not start in time") and close Pager. It is now read in the background, and syncing and saving wait for it.
- **Plain HTTP (phone):** the phone builds allowed unencrypted HTTP to any address. Pager now accepts plain HTTP only for an address on your own network (a home server by its LAN address) and never over the internet, and no longer follows a redirect from HTTPS to HTTP. Servers reached over HTTPS, as yours is, are not affected.
- **Encryption requests (phone, web, desktop):** two of the library's pending requests (a key upload, say) could run at once, send the same request twice and have the server refuse the second ("already exists"). They now run one at a time.
- **Screen readers (phone):** the round icon buttons are announced as buttons.

## 0.6.9 (phone, desktop, web)

- **Call button:** a phone icon in the top bar of a one-to-one chat starts a call with that person in the app that has them. Bridges carry messages, not calls, so Pager hands over to the right app and you do not have to find the person again.
  - WhatsApp and Signal: on the phone, a voice or video call starts at once when the person is in your phone's contacts (those apps add a call entry to the contact; this needs the permission to read your contacts that Pager asks for when you use your phone's contacts on the New page screen). Otherwise it opens their chat in the app, one tap from the call button. On the web and desktop it opens WhatsApp or Signal on their number.
  - Messenger: opens their conversation in Messenger.
  - SMS, Google Voice and any chat with a known number: on a phone, "Call with your phone" opens the dialler.
  - Needs a number Pager can tell: from the bridge's id for the person, a chat named with a number, or one of your own contacts with the same name. Groups get no button.
- **Media cache (phone):** downloaded pictures and files are cleaned every hour while Pager runs and kept under 300 MB, oldest first. Before, they were cleaned only when the app started, and the background service keeps it running for days, so the folder (decrypted copies of encrypted attachments included) only grew.

## 0.6.8 (phone, desktop)

- **Background sync (phone):** every restart of the background service (the watchdog does one every 5 minutes) started another copy of its two checking loops without stopping the old ones, so after a day there were hundreds, each asking the server. A restart now replaces them. This also saves battery and stops the server being asked over and over.
- **Saving your chats (phone):** the saved copy of your chats on the phone was written only after 8 quiet seconds, which a busy chat never gives, so nothing was saved while you were using it. It is now saved at most every 20 seconds.
- **Updates (phone):** after pressing Later, the update question came back each time you returned to the app. The same version is now offered again after a day (Settings > Check for updates always asks).
- **Closed to other apps (phone):** the boot and update receivers can no longer be started by other apps.
- **Uninstalling (Windows):** the uninstaller removes the launch-at-login entry, so Windows no longer tries to start a program that is gone at every login. It stays when Pager is only being updated.

## 0.6.7 (phone, desktop, web)

- **Dropping a file (desktop, web):** a file dropped anywhere except an open chat (the page list, settings) made Pager open that file in place of the app. It is now ignored there. In a chat, the "drop to add" hint no longer sticks after you drag out of the window, and no longer appears when you drag text or reorder pins.
- **Location (desktop):** the Linux app has no location service, so it now says so and points to the phone, instead of "couldn't get your location". Elsewhere the message says where to allow location.
- **Window (desktop):** the window only ever shows Pager's own page; nothing else can replace it.
- **Phone:** no visible change; unused code removed.

## 0.6.6 (desktop, web)

- **Window (desktop):** Windows could save a minimised window's position as off-screen and then open Pager where you could not see it; the window now reopens where it was, on a screen that is still connected, and remembers when it was maximised.
- **Launch at login (Windows):** the switch showed "off" after Pager restarted even though it was on.
- **Unread count (Windows):** the unread number now shows on Pager's taskbar icon.
- **Updates (desktop):** after pressing Later, the automatic check asked again every hour. It now asks about a version once a day (Check for updates in the menu or tray always asks). A full disk or a lost connection during the download is reported instead of leaving the update stuck.
- **Page that keeps crashing (desktop):** Pager reloads a crashed page at most three times a minute instead of for ever.
- **Menu (desktop):** a Pager menu with the version, Check for updates, Show the problem log and Quit.
- **Logs:** on the desktop, Settings > Advanced > Logs also shows the app shell's own log (a page or graphics process that died, a page that stopped answering).
- **Shutdown (Windows):** closing to the tray no longer holds up logging off or shutting down.
- **Notifications (desktop):** clicking one always opens its chat; Electron could drop the notification before the click on some systems.
- **Colours (Linux):** the KDE theme was followed only until the first change, because KDE replaces its colour file instead of editing it; the GNOME accent colour and light or dark choice are now followed live too.
- **Security:** the desktop app moves to Electron 44.10.2, which distrusts the compromised eMudhra certificate authorities (the same change Synapse 1.164 made).

## Server (no app update needed)

- **Nightly maintenance:** `./scripts/maintenance.sh --install` sets up a job that runs every night around 05:15. It restarts a Pager timer or service that stopped, reports a container that is not running, makes a backup if the newest is more than 30 hours old, installs newer bridge versions (one at a time, after a backup less than 36 hours old; a bridge that does not start is put back), installs newer Synapse patch releases (after a backup less than 24 hours old; it goes back if Synapse does not become healthy; bigger steps are left for you), and cleans up old images, build cache and logs. Admin > Logs warns when a job failed or nothing has run for three days.
- **Manual backups are locked:** `pager backup` now uses the same backup key as the nightly backups. A passphrase only with `--passphrase`, an unlocked file only with `--no-encrypt`. Before, a backup started without a terminal (over SSH) was silently left unlocked.
- **Cleaned up:** three scripts that no longer apply are gone (`speed-up-bridges.sh` and `skip-bridge-backlog.sh`, made unnecessary by the shared bridge registration, and `create-bridge-dbs.sh`, which `setup.sh` and `pager restore` replaced); unused phone code and style rules removed; DEPLOY.md now describes the real backup, update and maintenance setup.
- **Log watcher:** no longer makes the database log an error each time it checks a bridge that keeps no encryption data (Discord, Telegram).

## 0.6.5 (phone, desktop, web)

- **Logs:** Settings > Advanced > Logs shows the problems this device ran into (crashes, sync that kept failing, encryption trouble), each with what the app was doing just before and just after, and the latest activity. A repeat is counted, not listed again. It can be copied or saved to a file. It stays on the device, nothing is sent anywhere, and message text, names, keys and tokens are never in it.

## 0.6.4 (phone, desktop, web)

- **Encryption details:** when this device cannot send something its encryption needs (for example the server refusing the device's keys), the problem log now says so. Before, these failures were silent, so "waiting for the keys" had no reason to show.
- **Server (no app update needed):** Admin > Logs now warns when a bridge remembers different keys for one of your devices than the device uploaded (that device would see everything from that bridge as locked), or when a device you use has no keys left to hand out. Checked every 15 minutes.

## 0.6.3 (phone)

- **Contacts (phone):** two of your phones could keep undoing each other's contact names, rewriting the contacts saved in your account every few seconds, all day. A phone now saves its address book only when that address book really changed, and never more than once in ten minutes. This also cuts the database write conflicts the server was logging.

## 0.6.2 (phone, desktop, web)

- **Admin > Logs:** what goes wrong on the server, live. Errors, crashes and things needing attention (a service that stopped or is unhealthy, a full disk, no recent backup) with the lines just before and after each one. Repeats are counted, not listed again; warnings are counted and hidden unless asked for; passwords and tokens are removed before anything is kept. You can copy an entry or dismiss it (it comes back only if it happens again). Needs the log watcher on the server: `./scripts/logwatch.sh --install`.

## 0.6.1 (phone, desktop, web)

- **Older Android phones (8 and 9):** the background sync service could fail to start, and on 8.0 and 8.1 the update check could not read the app's own version. Both are fixed.
- **Nudges and rings (phone):** the vibration was being refused because the app never asked for the permission; it now has it.
- **Android Auto (phone):** only the real Android Auto may connect to Pager's car screen (a test build still accepts any).
- **Maps (web, desktop):** a location message with a broken position no longer opens a map page.
- **Cleaned up:** unused code, imports and resources removed; Android lint now runs in the automatic checks, so new problems of that kind are caught before a release.
- **Server (no app update needed):** the Discord bridge no longer tries to post "can't decrypt" notices into rooms that are not its own (hundreds of refused attempts a day).

## 0.6.0 (phone, desktop, web; native 0.5.15)

- **One contact, one set of notification settings:** a contact's Notifications settings, mute, Low priority and snooze are the same on all of their chats: a second number, the same person on another network, merged or not. The chat's Notifications sheet says when they are shared.
- **Pinned pages show a glance:** when a message arrives on a pinned page while you are in the app, a short look at it appears over the pin's picture for a few seconds (it follows the page's preview setting: the words, only the sender, or "New message").
- **Alert sound in the app (phone):** a message on another page always sounds its alert while you are in Pager, whatever the "Sounds inside a page" switch says. It comes out of the same speaker or Bluetooth as your music and lowers the music for a moment.
- **No more "waiting for the key" alerts:** a message that cannot be read yet makes no alert. It waits for its key and then alerts with its own words; if the key does not come within a minute and a half it alerts as "New message".
- **Never missing a message:**
  - phone: alerts are posted by the app itself instead of being handed to the sync service (a message that came in while the service was restarting could be lost); a short wake lock while an alert is made; sync restarts the moment the network returns, and is checked every 45 seconds; if nothing has come in for 10 minutes while you are online, an alert says so; if the full alert cannot be made, a plain one is shown;
  - web and desktop: sync starts again by itself after sleep, a network change or a stuck connection;
  - native: a stuck sync connection is dropped and started again after 100 seconds instead of five minutes.

## 0.5.99 (phone, desktop, web; native 0.5.14)

- **Pins (web, desktop, phone, native):** a chat you had merged with another one could not be moved in the pin row. The merged row took its place from whichever of the two chats spoke last, even when that one was not pinned. It now takes the place of the pinned chat.

## 0.5.98 (desktop, web)

- **Pins:** you can drag a pin by its picture as well as its name. The browser's own picture drag used to cancel the move.

## 0.5.97 (phone, desktop, native 0.5.13)

- **Pins:** every pin gets its own place in the row when you move one. Before, pins that shared a number (the bridges can set them that way) could not be moved, and archived pins threw the positions off.
- **Updates:** the apps now look for updates on GitHub as well as on your server and take the newer one. A release no longer needs you at home.
- **Updates:** a change that only touches the phone no longer offers an update to the desktop apps, and the other way round.
- **Native 0.5.13:** same pin fix and update source.

## 0.5.95 (phone)

- **Android Auto:** the driving auto-reply and the quick replies work only while the phone is connected to Android Auto.

## 0.5.94 (phone)

- **Android Auto:** a driving auto-reply (one answer per chat every three hours, one-to-one chats only unless you choose otherwise, never muted chats) and ready-made quick replies. Both are set in Settings, Notifications, Android Auto, and in the car under More.

## 0.5.93 (phone)

- **Android Auto:** your chats as a list in the car. Each shows its latest messages, can be read aloud, answered by voice and marked read, and a menu starts a new conversation. Needs "Unknown sources" turned on in Android Auto's developer settings, because this beta feature is not open to the Play Store yet.

## 0.5.92 (phone)

- **Android Auto:** new messages come to the car as notifications that can be read aloud and answered by voice.

## 0.5.91 (phone, desktop, web)

- **Voice messages:** recorded as m4a (AAC) on the phone, and in browsers that can, so every bridge accepts them. The waveform is still sent.

## 0.5.90 (desktop, web, phone)

- **Voice messages:** recordings made in Chrome and the desktop app (WebM) are converted to Ogg/Opus before they are sent, which is what WhatsApp plays. The phone and the web app also send the volume waveform that WhatsApp shows.

## 0.5.89 (phone, desktop, web; native 0.5.12)

- **Encryption:** Settings, Encryption, Encryption details shows the device, the recovery backup, every message that is still locked with the reason, and a log of recent problems. It can be copied or saved to a file.

## 0.5.88 (phone)

- **E-ink:** the clock end of the Send button is shown at full strength while the message box is empty.

## 0.5.86 and 0.5.87 (phone, desktop, web; native 0.5.11)

- **Send and Send later** are one oval that is always shown, with a clock at the smaller end. The clock waits until there is something to send.

## 0.5.85 (phone, desktop, web; native 0.5.10)

- **Send later** has a visible button in every look and every app.
- **Web and desktop:** the + button, the emoji button and the other round buttons next to the message box no longer send what you have typed.

## 0.5.84 (phone, desktop, web)

- **Encryption:** Settings, Encryption says why some messages are locked.

## Native app

- **0.5.12:** Encryption details, as above.
- **0.5.9:** voice messages and files can be sent as replies; a message you sent before one the other side wrote counts as delivered; a page that has just opened stays at the newest message while pictures load.
- **0.5.8:** the Admin page can restart the Pager server.
