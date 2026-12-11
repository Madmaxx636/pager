// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Crypto, Transport, formatRecoveryKey, parseRecoveryKey } from "./crypto";

/** A tiny pretend homeserver: stores device keys, one-time keys and to-device messages, enough for two devices to talk. */
class FakeServer {
  deviceKeys: Record<string, Record<string, any>> = {};
  otks: Record<string, Record<string, Record<string, any>>> = {};
  fallback: Record<string, Record<string, Record<string, any>>> = {};
  inbox: Record<string, Record<string, any[]>> = {};
  tx(user: string, device: string): Transport {
    return async (_method, path, body: any) => {
      if (path.endsWith("/keys/upload")) {
        if (body.device_keys) (this.deviceKeys[user] ??= {})[device] = body.device_keys;
        for (const [id, key] of Object.entries(body.one_time_keys ?? {})) ((this.otks[user] ??= {})[device] ??= {})[id] = key;
        for (const [id, key] of Object.entries(body.fallback_keys ?? {})) ((this.fallback[user] ??= {})[device] ??= {})[id] = key;
        return { one_time_key_counts: { signed_curve25519: Object.keys(this.otks[user]?.[device] ?? {}).length } };
      }
      if (path.endsWith("/keys/query")) {
        const out: Record<string, any> = {};
        for (const u of Object.keys(body.device_keys ?? {})) out[u] = this.deviceKeys[u] ?? {};
        return { device_keys: out, failures: {} };
      }
      if (path.endsWith("/keys/claim")) {
        const out: Record<string, any> = {};
        for (const [u, devs] of Object.entries<any>(body.one_time_keys)) for (const d of Object.keys(devs)) {
          const pool = this.otks[u]?.[d] ?? {}; const id = Object.keys(pool)[0];
          const pick = id ? { [id]: pool[id] } : this.fallback[u]?.[d];
          if (id) delete pool[id];
          if (pick) (out[u] ??= {})[d] = pick;
        }
        return { one_time_keys: out, failures: {} };
      }
      const td = /sendToDevice\/([^/]+)\//.exec(path);
      if (td) {
        const type = decodeURIComponent(td[1]);
        for (const [u, devs] of Object.entries<any>(body.messages)) for (const [d, content] of Object.entries(devs)) ((this.inbox[u] ??= {})[d] ??= []).push({ type, sender: user, content });
        return {};
      }
      return {};
    };
  }
  versions = 0; deleted = 0; wrongPuts = 0;
  backup: { version?: string; auth?: any; keys: Record<string, any> } = { keys: {} };
  backupTx(base: Transport): Transport {
    return async (method, path, body: any) => {
      if (path.includes("/room_keys/version")) {
        if (method === "DELETE") { this.deleted += 1; this.backup = { keys: {} }; return {}; }
        if (method === "POST") { this.versions += 1; this.backup = { version: String(this.versions), auth: body.auth_data, keys: {} }; return { version: String(this.versions) }; }
        return this.backup.version ? { version: this.backup.version, auth_data: this.backup.auth, algorithm: "m.megolm_backup.v1.curve25519-aes-sha2" } : (() => { throw new Error("none"); })();
      }
      if (path.includes("/room_keys/keys")) {
        if (method === "PUT") {
          const v = /version=([^&]+)/.exec(path)?.[1];
          if (v && v !== this.backup.version) { this.wrongPuts += 1; throw new Error("Wrong room_keys version. Current version is " + this.backup.version); }
          for (const [r, v] of Object.entries<any>(body.rooms)) for (const [s, d] of Object.entries<any>(v.sessions)) ((this.backup.keys[r] ??= { sessions: {} }).sessions)[s] = d; return { count: 1, etag: "x" }; }
        const one = /\/room_keys\/keys\/([^/?]+)\/([^/?]+)/.exec(path);
        if (one) { const s = this.backup.keys[decodeURIComponent(one[1])]?.sessions?.[decodeURIComponent(one[2])]; if (!s) throw new Error("M_NOT_FOUND"); return s; }
        return { rooms: this.backup.keys };
      }
      return base(method, path, body);
    };
  }
  takeInbox(user: string, device: string) { const m = this.inbox[user]?.[device] ?? []; if (this.inbox[user]) this.inbox[user][device] = []; return m; }
}

describe("end-to-end encryption", () => {
  it("two devices exchange an encrypted message", async () => {
    const server = new FakeServer();
    const alice = await Crypto.create(server.tx("@alice:x", "A"), "@alice:x", "A");
    const bob = await Crypto.create(server.tx("@bob:x", "B"), "@bob:x", "B");
    await alice.receiveSync({ device_one_time_keys_count: { signed_curve25519: 0 } });
    await bob.receiveSync({ device_one_time_keys_count: { signed_curve25519: 0 } });

    const sent = await alice.encrypt("!room:x", "m.room.message", { msgtype: "m.text", body: "hello bob" }, ["@alice:x", "@bob:x"]);
    expect(sent.algorithm).toBe("m.megolm.v1.aes-sha2");
    expect(JSON.stringify(sent)).not.toContain("hello bob");

    await bob.receiveSync({ to_device: { events: server.takeInbox("@bob:x", "B") } });
    const clear = await bob.decrypt("!room:x", { type: "m.room.encrypted", event_id: "$1", sender: "@alice:x", origin_server_ts: 1, content: sent });
    expect(clear?.type).toBe("m.room.message");
    expect(clear?.content.body).toBe("hello bob");
    expect(clear?.event_id).toBe("$1");

    // and a message that arrives before its key cannot be read yet, then can
    const later = await alice.encrypt("!room:x", "m.room.message", { msgtype: "m.text", body: "second" }, ["@alice:x", "@bob:x"]);
    const ev = { type: "m.room.encrypted", event_id: "$2", sender: "@alice:x", origin_server_ts: 2, content: later };
    expect((await bob.decrypt("!room:x", ev))?.content.body).toBe("second"); // same megolm session: key already shared
    const stranger = await Crypto.create(server.tx("@carol:x", "C"), "@carol:x", "C");
    expect(await stranger.decrypt("!room:x", ev)).toBeUndefined();
    alice.close(); bob.close(); stranger.close();
  }, 30000);

  it("recovery key: a brand new device gets old messages back", async () => {
    const server = new FakeServer();
    const alice = await Crypto.create(server.tx("@alice:x", "A"), "@alice:x", "A");
    const bob1 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B1")), "@bob:x", "B1");
    await alice.receiveSync({}); await bob1.receiveSync({});
    const sent = await alice.encrypt("!room:x", "m.room.message", { msgtype: "m.text", body: "from before" }, ["@alice:x", "@bob:x"]);
    await bob1.receiveSync({ to_device: { events: server.takeInbox("@bob:x", "B1") } });
    const ev = { type: "m.room.encrypted", event_id: "$1", sender: "@alice:x", origin_server_ts: 1, content: sent };
    expect((await bob1.decrypt("!room:x", ev))?.content.body).toBe("from before");

    const recovery = await bob1.createBackup();
    expect(recovery).toMatch(/^[1-9A-HJ-NP-Za-km-z ]+$/);
    await bob1.pump(); await bob1.pump();
    expect(Object.keys(server.backup.keys).length).toBe(1); // the key was saved, scrambled, on the server

    const bob2 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B2")), "@bob:x", "B2");
    expect(await bob2.decrypt("!room:x", ev)).toBeUndefined(); // a new device cannot read it...
    await expect(bob2.restoreBackup(formatRecoveryKey(new Uint8Array(32)))).rejects.toThrow(/doesn't match/);
    expect(await bob2.restoreBackup(recovery)).toBe(1);
    expect((await bob2.decrypt("!room:x", ev))?.content.body).toBe("from before"); // ...until it has the recovery key
    alice.close(); bob1.close(); bob2.close();
  }, 30000);

  it("lost the recovery key: a device that still works makes a new one, and the old one stops working", async () => {
    const server = new FakeServer();
    const alice = await Crypto.create(server.tx("@alice:x", "A"), "@alice:x", "A");
    const bob1 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B1")), "@bob:x", "B1");
    await alice.receiveSync({}); await bob1.receiveSync({});
    const sent = await alice.encrypt("!room:x", "m.room.message", { msgtype: "m.text", body: "keep me" }, ["@alice:x", "@bob:x"]);
    await bob1.receiveSync({ to_device: { events: server.takeInbox("@bob:x", "B1") } });
    const ev = { type: "m.room.encrypted", event_id: "$1", sender: "@alice:x", origin_server_ts: 1, content: sent };
    expect((await bob1.decrypt("!room:x", ev))?.content.body).toBe("keep me");
    const lost = await bob1.createBackup();
    await bob1.pump(); await bob1.pump();
    const fresh = await bob1.createBackup(); // "Replace": same device, new key and a new backup
    await bob1.pump(); await bob1.pump();
    expect(fresh).not.toBe(lost);
    expect(Object.keys(server.backup.keys).length).toBe(1); // everything was saved again under the new key

    const bob2 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B2")), "@bob:x", "B2");
    await expect(bob2.restoreBackup(lost)).rejects.toThrow(/doesn't match/);
    expect(await bob2.restoreBackup(fresh)).toBe(1);
    expect((await bob2.decrypt("!room:x", ev))?.content.body).toBe("keep me");
    alice.close(); bob1.close(); bob2.close();
  }, 30000);

  it("reset: the old backup is wiped, a new key is made, and another device sees that its key is out of date", async () => {
    const server = new FakeServer();
    const alice = await Crypto.create(server.tx("@alice:x", "A"), "@alice:x", "A");
    const bob1 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B1")), "@bob:x", "B1");
    await alice.receiveSync({}); await bob1.receiveSync({});
    const sent = await alice.encrypt("!room:x", "m.room.message", { msgtype: "m.text", body: "keep me" }, ["@alice:x", "@bob:x"]);
    await bob1.receiveSync({ to_device: { events: server.takeInbox("@bob:x", "B1") } });
    const ev = { type: "m.room.encrypted", event_id: "$1", sender: "@alice:x", origin_server_ts: 1, content: sent };
    expect((await bob1.decrypt("!room:x", ev))?.content.body).toBe("keep me");
    const first = await bob1.createBackup(); await bob1.pump(); await bob1.pump();
    const bob2 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B2")), "@bob:x", "B2");
    await bob2.restoreBackup(first);
    expect(await bob2.localBackupVersion()).toBe("1");
    const fresh = await bob1.resetBackup(); await bob1.pump(); await bob1.pump();
    expect(server.deleted).toBe(1);                                  // the old backup (and every key saved in it) was deleted
    expect(fresh).not.toBe(first);
    expect((await bob1.backupVersion())?.version).toBe("2");
    expect(await bob1.localBackupVersion()).toBe("2");               // the device that reset is in step
    expect(await bob2.localBackupVersion()).toBe("1");               // the other one is not: it will ask for the new key
    await expect(bob2.restoreBackup(first)).rejects.toThrow(/doesn't match/);
    expect(await bob2.restoreBackup(fresh)).toBe(1);                 // this device's keys were saved again under the new key
    expect(await bob2.localBackupVersion()).toBe("2");
    alice.close(); bob1.close(); bob2.close();
  }, 30000);

  it("a backup replaced on another device: saving to the old one stops instead of failing every round", async () => {
    const server = new FakeServer();
    const alice = await Crypto.create(server.tx("@alice:x", "A"), "@alice:x", "A");
    const bob1 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B1")), "@bob:x", "B1");
    const bob2 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B2")), "@bob:x", "B2");
    await alice.receiveSync({}); await bob1.receiveSync({}); await bob2.receiveSync({});
    const first = await bob1.createBackup(); await bob1.pump();
    await bob2.restoreBackup(first);
    await bob1.resetBackup(); await bob1.pump();                     // bob1 makes a new backup; bob2 still holds the old one
    await alice.encrypt("!room:x", "m.room.message", { msgtype: "m.text", body: "new" }, ["@alice:x", "@bob:x"]);
    await bob2.receiveSync({ to_device: { events: server.takeInbox("@bob:x", "B2") } });
    await bob2.pump(); await bob2.pump(); await bob2.pump();
    expect(server.wrongPuts).toBe(1);                                // refused once, then not tried again
    alice.close(); bob1.close(); bob2.close();
  }, 30000);

  it("a message whose key never reached this device is opened with its key from the backup", async () => {
    const server = new FakeServer();
    const alice = await Crypto.create(server.tx("@alice:x", "A"), "@alice:x", "A");
    const bob1 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B1")), "@bob:x", "B1");
    const bob2 = await Crypto.create(server.backupTx(server.tx("@bob:x", "B2")), "@bob:x", "B2");
    await alice.receiveSync({}); await bob1.receiveSync({}); await bob2.receiveSync({});
    const recovery = await bob1.createBackup();
    await bob2.restoreBackup(recovery).catch(() => 0); // nothing in the backup yet: this just gives bob2 the backup key
    const sent = await alice.encrypt("!room:x", "m.room.message", { msgtype: "m.text", body: "only bob1 got the key" }, ["@alice:x", "@bob:x"]);
    // the key goes to both of bob's devices, but suppose bob2 never gets its copy
    await bob1.receiveSync({ to_device: { events: server.takeInbox("@bob:x", "B1") } });
    server.takeInbox("@bob:x", "B2");
    await bob1.pump(); await bob1.pump(); // bob1 saves the key to the backup
    const ev = { type: "m.room.encrypted", event_id: "$1", sender: "@alice:x", origin_server_ts: 1, content: sent };
    expect(await bob2.decrypt("!room:x", ev)).toBeUndefined();
    expect(await bob2.fetchKeyFromBackup("!room:x", sent.session_id)).toBe(true);
    expect((await bob2.decrypt("!room:x", ev))?.content.body).toBe("only bob1 got the key");
    expect(await bob2.fetchKeyFromBackup("!room:x", "nope")).toBe(false);
    alice.close(); bob1.close(); bob2.close();
  }, 30000);

  it("key file: a passphrase-protected export restores history on another device, even with no backup", async () => {
    const server = new FakeServer();
    const alice = await Crypto.create(server.tx("@alice:x", "A"), "@alice:x", "A");
    const bob1 = await Crypto.create(server.tx("@bob:x", "B1"), "@bob:x", "B1");
    await alice.receiveSync({}); await bob1.receiveSync({});
    const sent = await alice.encrypt("!room:x", "m.room.message", { msgtype: "m.text", body: "in the file" }, ["@alice:x", "@bob:x"]);
    await bob1.receiveSync({ to_device: { events: server.takeInbox("@bob:x", "B1") } });
    const ev = { type: "m.room.encrypted", event_id: "$1", sender: "@alice:x", origin_server_ts: 1, content: sent };
    const file = await bob1.exportKeys("correct horse");
    expect(file).not.toContain("in the file");

    const bob2 = await Crypto.create(server.tx("@bob:x", "B2"), "@bob:x", "B2");
    expect(await bob2.decrypt("!room:x", ev)).toBeUndefined();
    await expect(bob2.importKeys(file, "wrong")).rejects.toThrow(/passphrase/);
    expect(await bob2.importKeys(file, "correct horse")).toBe(1);
    expect((await bob2.decrypt("!room:x", ev))?.content.body).toBe("in the file");
    alice.close(); bob1.close(); bob2.close();
  }, 30000);

  it("recovery key text round-trips and catches typos", () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
    const text = formatRecoveryKey(key);
    expect(parseRecoveryKey(text)).toEqual(key);
    expect(parseRecoveryKey(text.toLowerCase().length ? text.replace(/ /g, "") : text)).toEqual(key);
    expect(() => parseRecoveryKey(text.slice(0, -2) + "zz")).toThrow();
  });
});
