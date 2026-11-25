// Sends real encrypted messages to alice from a second encrypting device (the app's own encryption library, in Node), to see how a phone app copes: the app being looked at is
// signed in as alice on the test server (an Android emulator with `adb reverse tcp:18081 tcp:18081`, or any browser). What it receives is what a bridge's encrypted chat gives it:
// scrambled messages, and the keys to read them sent separately as to-device messages. Run it through tsx, after `node stack.mjs up && node stack.mjs seed`:
//
//   node --import ../api/node_modules/tsx/dist/loader.mjs phone-sim.mjs [page name] [the other person's user name] [message ...]
//
// A new page name and a new user name each time give a new room and a new encryption key, so a second run is a fresh test, not a repeat of the first.
import { encryptedSim } from "./encrypted-sim.mjs";

const [name = "Secure Sam", other = "sam", ...texts] = process.argv.slice(2);
const sim = await encryptedSim(name, other);
for (const t of texts.length ? texts : ["Hello from an encrypting device"]) await sim.text(t);
console.log(`sent to ${sim.room} (page "${name}", from @${other})`);
await sim.close();
process.exit(0);
