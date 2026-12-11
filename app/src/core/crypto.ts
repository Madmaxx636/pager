// End-to-end encryption (Matrix Olm/Megolm) for the web and desktop apps, using the matrix-sdk-crypto Rust library compiled to WebAssembly.
// This file is the glue: it feeds sync data in, sends the library's own requests (keys, to-device messages), decrypts incoming events
// and encrypts outgoing ones. It knows nothing about the rest of the app, so two instances can be tested against each other.
import * as sdk from "@matrix-org/matrix-sdk-crypto-wasm";
import { crumb } from "./applog";
import { asVault, VAULT_TYPE, type Vault } from "./keyvault";

type J = Record<string, any>;
/** How to talk to the homeserver. The app passes its HTTP client; tests pass a fake server. */
export type Transport = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) => Promise<any>;

const enc = encodeURIComponent;
let wasmReady: Promise<void> | undefined;
/** Loads the WebAssembly once. (Under Node, as in tests, it is already loaded.) */
export function loadCryptoLibrary() {
  wasmReady ??= (async () => {
    if (typeof (sdk as J).initAsync !== "function") return;
    // The desktop app is loaded from disk, where fetch() cannot read the file: its shell hands us the bytes instead.
    const bytes = typeof window !== "undefined" ? await window.pagerDesktop?.readCryptoWasm?.() : undefined;
    if (bytes) {
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/wasm" }));
      try { await (sdk as J).initAsync(url); } finally { URL.revokeObjectURL(url); }
    } else await (sdk as J).initAsync();
  })();
  return wasmReady;
}

export const isEncryptedType = (t: unknown) => t === "m.room.encrypted";

export class Crypto {
  private constructor(readonly machine: sdk.OlmMachine, private tx: Transport, readonly userId: string, readonly deviceId: string) {}
  /** Called when a key arrives that may unlock messages we could not read before. */
  onKeys?: (roomIds: string[]) => void;

  /** Starts (or resumes) this device's encryption keys. With a store name the keys persist in the browser's IndexedDB. */
  static async create(tx: Transport, userId: string, deviceId: string, storeName?: string): Promise<Crypto> {
    await loadCryptoLibrary();
    const machine = await sdk.OlmMachine.initialize(new sdk.UserId(userId), new sdk.DeviceId(deviceId), storeName);
    const c = new Crypto(machine, tx, userId, deviceId);
    machine.registerRoomKeyUpdatedCallback(async (infos) => c.onKeys?.([...new Set(infos.map((i) => i.roomId.toString()))]));
    return c;
  }

  // ---- Requests the library wants sent ---------------------------------------------------------------------------------

  /** Sends everything the library has queued (key uploads, device queries, key sharing) and reports the answers back. */
  /** One pump at a time: two that overlap both fetch the same waiting requests (a key upload, say) and send them twice, and the server refuses the second. */
  private pumping: Promise<void> = Promise.resolve();
  pump(): Promise<void> {
    const run = this.pumping.then(() => this.pumpNow());
    this.pumping = run.catch(() => {});
    return run;
  }
  private async pumpNow(): Promise<void> {
    if (this.closed) return;
    for (let round = 0; round < 5; round++) {
      const requests = await this.machine.outgoingRequests();
      if (!requests.length) break;
      for (const r of requests) await this.send(r);
    }
    // Keys waiting to be saved to the recovery backup are fetched separately.
    if (!this.backupReplaced && await this.machine.isBackupEnabled()) {
      for (let i = 0; i < 20 && !this.backupReplaced; i++) { const r = await this.machine.backupRoomKeys(); if (!r) break; await this.send(r); }
    }
  }

  private async send(r: any): Promise<void> {
    if (this.closed) return;
    let res: unknown;
    try {
      switch (r.type) {
        case sdk.RequestType.KeysUpload: res = await this.tx("POST", "/_matrix/client/v3/keys/upload", JSON.parse(r.body)); break;
        case sdk.RequestType.KeysQuery: res = await this.tx("POST", "/_matrix/client/v3/keys/query", JSON.parse(r.body)); break;
        case sdk.RequestType.KeysClaim: res = await this.tx("POST", "/_matrix/client/v3/keys/claim", JSON.parse(r.body)); break;
        case sdk.RequestType.ToDevice: res = await this.tx("PUT", `/_matrix/client/v3/sendToDevice/${enc(r.event_type)}/${enc(r.txn_id)}`, JSON.parse(r.body)); break;
        case sdk.RequestType.SignatureUpload: res = await this.tx("POST", "/_matrix/client/v3/keys/signatures/upload", JSON.parse(r.body)); break;
        case sdk.RequestType.KeysBackup: res = await this.tx("PUT", `/_matrix/client/v3/room_keys/keys?version=${enc(r.version)}`, JSON.parse(r.body)); break;
        case sdk.RequestType.RoomMessage: res = await this.tx("PUT", `/_matrix/client/v3/rooms/${enc(r.room_id)}/send/${enc(r.event_type)}/${enc(r.txn_id)}`, JSON.parse(r.content ?? r.body)); break;
        default: return; // cross-signing upload needs interactive sign-in; not used yet
      }
    } catch (e) {
      // Another device made a new backup, so the server refuses saves to this one ("Wrong room_keys version"). That can never work again, and it was
      // retried every ten minutes for days. Stop until the new recovery key is entered or a new backup is made here (Settings asks for the key).
      if (r.type === sdk.RequestType.KeysBackup && /room_keys version/i.test(String((e as { message?: unknown })?.message ?? e))) {
        if (!this.backupReplaced) this.note("the backup was replaced on another device: saving to it stops until the new recovery key is entered here");
        this.backupReplaced = true; return;
      }
      this.noteRequest(r.type, e); return; /* the library will offer the request again */
    }
    try { await this.machine.markRequestAsSent(r.id, r.type, JSON.stringify(res ?? {})); } catch { /* closed while the request was in flight */ }
  }

  private backupReplaced = false;
  private failedAt = new Map<string, number>();
  /** A request the library wants sent failed. It offers it again, so say so only now and then: a key upload the server keeps refusing is the kind of thing that leaves messages locked. */
  private noteRequest(type: unknown, e: unknown): void {
    if (this.closed) return;
    const name = String((sdk.RequestType as unknown as Record<string, unknown>)[String(type)] ?? type);
    const msg = String((e as { message?: unknown })?.message ?? e).slice(0, 120);
    const key = name + msg, now = Date.now();
    if (now - (this.failedAt.get(key) ?? 0) < 600_000) return;
    this.failedAt.set(key, now);
    this.note(`could not send ${name}: ${msg}`);
  }

  // ---- Sync ------------------------------------------------------------------------------------------------------------

  /** Hands the encryption parts of a /sync response to the library. Call before decrypting that response's events. */
  async receiveSync(sync: J): Promise<void> {
    const toDevice = JSON.stringify(sync.to_device?.events ?? []);
    const lists = new sdk.DeviceLists((sync.device_lists?.changed ?? []).map((u: string) => new sdk.UserId(u)), (sync.device_lists?.left ?? []).map((u: string) => new sdk.UserId(u)));
    const counts = new Map<string, number>(Object.entries(sync.device_one_time_keys_count ?? {}) as [string, number][]);
    const fallback = new Set<string>((sync.device_unused_fallback_key_types ?? sync["org.matrix.msc2732.device_unused_fallback_key_types"] ?? []) as string[]);
    await this.machine.receiveSyncChanges(toDevice, lists, counts, fallback, new sdk.DecryptionSettings(sdk.TrustRequirement.Untrusted));
    await this.pump();
  }

  // ---- Reading ---------------------------------------------------------------------------------------------------------

  /** Decrypts one m.room.encrypted event. Returns the readable event, or undefined if we do not have the key (yet). */
  async decrypt(roomId: string, event: J): Promise<J | undefined> {
    if (!isEncryptedType(event.type)) return event;
    try {
      const r = await this.machine.decryptRoomEvent(JSON.stringify(event), new sdk.RoomId(roomId), new sdk.DecryptionSettings(sdk.TrustRequirement.Untrusted));
      const clear = JSON.parse(r.event);
      // Keep the envelope (id, sender, time, relations) and take what was hidden: the real type and content.
      this.locked.delete(String(event.event_id));
      return { ...event, type: clear.type, content: clear.content, pagerEncrypted: true };
    } catch (e) {
      const x = e as { code?: unknown; maybe_withheld?: string; message?: string };
      const why = x.maybe_withheld ? `the sender kept the key back (${x.maybe_withheld})` : /missing|room ?key|no session/i.test(`${x.code ?? ""} ${x.message ?? ""}`) ? "the key never arrived" : (x.code === 6 && !String(x.message ?? "") && !(event.content as { session_id?: string } | undefined)?.session_id) ? "cannot be read: it has no key session, so it is not a normal encrypted message" : `${x.code ?? "error"}: ${String(x.message ?? "").slice(0, 60)}`;
      const id = String(event.event_id), old = this.locked.get(id), session = String((event.content as { session_id?: string } | undefined)?.session_id ?? "");
      this.locked.set(id, { room: roomId, session, why, since: old?.since ?? Date.now() });
      if (old?.why !== why) this.note(`${why}  event ${id.slice(0, 12)}  session ${session.slice(0, 10)}  room ${roomId.slice(0, 14)}`);
      return undefined;
    }
  }

  /** Why each message that could not be read is still locked (by event id): the most useful clue when keys go missing. */
  private locked = new Map<string, { room: string; session: string; why: string; since: number }>();
  /** Kept in this browser so it is still there after a reload, and after the message has long since unlocked. */
  note(line: string) {
    crumb("encryption", line);
    try { const k = "pager.e2ee.log"; const all = (localStorage.getItem(k) ?? "").split("\n").filter(Boolean); all.push(`${new Date().toISOString().replace("T", " ").slice(0, 19)}  ${line}`); localStorage.setItem(k, all.slice(-150).join("\n")); } catch { /* nowhere to keep it */ }
  }
  problemLog(): string[] { try { return (localStorage.getItem("pager.e2ee.log") ?? "").split("\n").filter(Boolean); } catch { return []; } }
  /** One line for each message that is still locked. */
  lockedLines(): string[] { return [...this.locked].sort((a, b) => a[1].since - b[1].since).map(([id, v]) => `event ${id.slice(0, 14)}  room ${v.room.slice(0, 18)}  session ${v.session.slice(0, 12)}  since ${new Date(v.since).toLocaleString()}  ${v.why}`); }
  whyLocked(): string {
    const n = new Map<string, number>(); for (const v of this.locked.values()) n.set(v.why, (n.get(v.why) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, c]) => `${k} ×${c}`).join("; ");
  }

  // ---- Writing ---------------------------------------------------------------------------------------------------------

  /** Encrypts an event for a room. `members` is everyone in the room, so their devices all get the key. */
  /** Gets a page ready to send in before you type (devices, secure channels, room key), so the first message of a visit is not slow. */
  async prepare(roomId: string, members: string[]): Promise<void> {
    const users = () => members.map((u) => new sdk.UserId(u));
    await this.machine.updateTrackedUsers(users());
    await this.pump();
    const claim = await this.machine.getMissingSessions(users());
    if (claim) await this.send(claim);
    const settings = new sdk.EncryptionSettings();
    settings.sharingStrategy = sdk.CollectStrategy.allDevices();
    for (const s of await this.machine.shareRoomKey(new sdk.RoomId(roomId), users(), settings)) await this.send(s);
  }

  async encrypt(roomId: string, type: string, content: J, members: string[]): Promise<J> {
    // The library takes ownership of the id objects it is given, so each call gets fresh ones.
    const users = () => members.map((u) => new sdk.UserId(u));
    await this.machine.updateTrackedUsers(users());
    await this.pump(); // learn their devices
    const claim = await this.machine.getMissingSessions(users());
    if (claim) await this.send(claim);
    const settings = new sdk.EncryptionSettings();
    settings.sharingStrategy = sdk.CollectStrategy.allDevices(); // the bridges' devices are not cross-signed, and they are the ones we write to
    const shares = await this.machine.shareRoomKey(new sdk.RoomId(roomId), users(), settings);
    for (const s of shares) await this.send(s);
    const encrypted = await this.machine.encryptRoomEvent(new sdk.RoomId(roomId), type, JSON.stringify(content));
    void this.pump().catch(() => {});
    return JSON.parse(encrypted);
  }

  // ---- Recovery key (online key backup) ----------------------------------------------------------------------------------
  // Your message keys are copied, themselves encrypted, to your server. Only the recovery key can open that copy, so a new device
  // (or a reinstall) with the recovery key gets its history back, and the server learns nothing.

  async backupVersion(): Promise<{ version: string; publicKey: string } | undefined> {
    try {
      const v = await this.tx("GET", "/_matrix/client/v3/room_keys/version");
      return v?.version ? { version: String(v.version), publicKey: v.auth_data?.public_key } : undefined;
    } catch { return undefined; }
  }

  /** The backup version this device is saving to (undefined when none). It differs from the server's when another device made a new recovery key. */
  async localBackupVersion(): Promise<string | undefined> {
    try { const k = await this.machine.getBackupKeys(); return k?.backupVersion ? String(k.backupVersion) : undefined; } catch { return undefined; }
  }

  /** The recovery key this device is saving to, as the text people keep (undefined when the device has none). */
  async currentRecoveryKey(): Promise<string | undefined> {
    try { const k = await this.machine.getBackupKeys(); return k?.decryptionKey ? formatRecoveryKey(base64ToBytes(k.decryptionKey.toBase64())) : undefined; } catch { return undefined; }
  }

  // The master password's locked copy of the recovery key lives in the account (see keyvault.ts). Clearing it writes an empty one: Matrix has no delete for account data.
  // (Asked for at most once a minute: the status screen refreshes often, and an account without a master password answers 404 every time.)
  private vaultSeen?: { at: number; vault?: Vault };
  async getVault(fresh = false): Promise<Vault | undefined> {
    if (!fresh && this.vaultSeen && Date.now() - this.vaultSeen.at < 60_000) return this.vaultSeen.vault;
    let vault: Vault | undefined;
    try { vault = asVault(await this.tx("GET", `/_matrix/client/v3/user/${enc(this.userId)}/account_data/${VAULT_TYPE}`)); } catch { /* none set */ }
    this.vaultSeen = { at: Date.now(), vault }; return vault;
  }
  async putVault(v: Vault | Record<string, never>): Promise<void> { await this.tx("PUT", `/_matrix/client/v3/user/${enc(this.userId)}/account_data/${VAULT_TYPE}`, v); this.vaultSeen = { at: Date.now(), vault: asVault(v) }; }

  /** True when this device is saving its keys to the backup. */
  async backupOn(): Promise<boolean> { return this.machine.isBackupEnabled(); }

  /** Starts a new backup and returns the recovery key to show the person once. */
  async createBackup(): Promise<string> {
    const key = sdk.BackupDecryptionKey.createRandomKey();
    const publicKey = key.megolmV1PublicKey.publicKeyBase64;
    const authData: J = { public_key: publicKey };
    const signed = JSON.parse((await this.machine.sign(canonicalJson(authData))).asJSON());
    const created = await this.tx("POST", "/_matrix/client/v3/room_keys/version", { algorithm: "m.megolm_backup.v1.curve25519-aes-sha2", auth_data: { ...authData, signatures: signed } });
    const version = String(created.version);
    // A new backup starts empty: turn the old one off so every key this device has is saved again under the new key.
    await this.machine.disableBackup();
    await this.machine.saveBackupDecryptionKey(key, version);
    await this.machine.enableBackupV1(publicKey, version); this.backupReplaced = false;
    void this.pump().catch(() => {});
    return formatRecoveryKey(base64ToBytes(key.toBase64()));
  }

  /**
   * Starts over: deletes the backup on the server (the saved copy of every old key goes with it) and makes a new one with a new recovery key.
   * This device keeps the keys it holds and saves them to the new backup; every other device is asked for the new key the next time it looks.
   */
  async resetBackup(): Promise<string> {
    const old = await this.backupVersion();
    if (old) await this.tx("DELETE", `/_matrix/client/v3/room_keys/version/${enc(old.version)}`);
    return this.createBackup();
  }

  /** Reads the backup with a recovery key, imports every key into this device, and keeps saving to that backup. */
  async restoreBackup(recoveryKey: string, onProgress?: (done: number, total: number) => void): Promise<number> {
    const raw = parseRecoveryKey(recoveryKey);
    const key = sdk.BackupDecryptionKey.fromBase64(bytesToBase64(raw));
    const info = await this.backupVersion();
    if (!info) throw new Error("There is no backup to restore from");
    if (info.publicKey !== key.megolmV1PublicKey.publicKeyBase64) throw new Error("That recovery key doesn't match this account's backup");
    const data = await this.tx("GET", `/_matrix/client/v3/room_keys/keys?version=${enc(info.version)}`);
    const rooms = new Map<sdk.RoomId, Map<string, any>>();
    let total = 0;
    for (const [roomId, room] of Object.entries<any>(data.rooms ?? {})) {
      const sessions = new Map<string, any>();
      for (const [sessionId, s] of Object.entries<any>(room.sessions ?? {})) {
        try {
          const sd = s.session_data;
          const clear = JSON.parse(key.decryptV1(sd.ephemeral, sd.mac, sd.ciphertext));
          sessions.set(sessionId, clear); total++;
        } catch { /* a key made by something else; skip it */ }
      }
      if (sessions.size) rooms.set(new sdk.RoomId(roomId), sessions);
    }
    await this.machine.importBackedUpRoomKeys(rooms, (done: bigint, all: bigint) => onProgress?.(Number(done), Number(all)), info.version);
    await this.machine.saveBackupDecryptionKey(sdk.BackupDecryptionKey.fromBase64(bytesToBase64(raw)), info.version);
    await this.machine.enableBackupV1(info.publicKey, info.version); this.backupReplaced = false;
    void this.pump().catch(() => {});
    return total;
  }

  /** True when every bridge bot among [bots] has encryption keys on the server, so it can read and write encrypted messages. */
  async botsCanEncrypt(bots: string[]): Promise<boolean> {
    if (!bots.length) return true;
    const r = await this.tx("POST", "/_matrix/client/v3/keys/query", { timeout: 10000, device_keys: Object.fromEntries(bots.map((b) => [b, []])) });
    return bots.every((b) => Object.keys(r.device_keys?.[b] ?? {}).length > 0);
  }

  /**
   * Asks the recovery backup for the key to one message we could not read. Other devices of yours save the keys they receive to the
   * backup, so a phone that was off, or newer than the message, can still get it. Returns true if a key was fetched.
   */
  async fetchKeyFromBackup(roomId: string, sessionId: string): Promise<boolean> {
    try {
      const keys = await this.machine.getBackupKeys();
      const dk = keys?.decryptionKey, version = keys?.backupVersion;
      if (!dk || !version) return false;
      const data = await this.tx("GET", `/_matrix/client/v3/room_keys/keys/${enc(roomId)}/${enc(sessionId)}?version=${enc(version)}`);
      const sd = data?.session_data;
      if (!sd) return false;
      const clear = JSON.parse(dk.decryptV1(sd.ephemeral, sd.mac, sd.ciphertext));
      await this.machine.importBackedUpRoomKeys(new Map([[new sdk.RoomId(roomId), new Map([[sessionId, clear]])]]), () => {}, version);
      return true;
    } catch { return false; }
  }

  // ---- Key file (a second way back in) ----------------------------------------------------------------------------------
  // Every message key this device has, scrambled with a passphrase you choose, as text you can store anywhere. If the recovery key is
  // ever lost, this file and its passphrase read your history; and it works without the server.

  async exportKeys(passphrase: string): Promise<string> {
    const keys = await this.machine.exportRoomKeys(() => true);
    return sdk.OlmMachine.encryptExportedRoomKeys(keys, passphrase, 200_000);
  }

  /** Reads a key file made by exportKeys (or by Element). Returns how many keys were new to this device. */
  async importKeys(text: string, passphrase: string): Promise<number> {
    let json: string;
    try { json = sdk.OlmMachine.decryptExportedRoomKeys(text.trim(), passphrase); }
    catch { throw new Error("That passphrase doesn't open this file, or the file is damaged"); }
    const r = await this.machine.importExportedRoomKeys(json, () => {});
    void this.pump().catch(() => {}); // new keys also go into the backup
    return Number(r.importedCount);
  }

  private closed = false;
  close() { this.closed = true; try { this.machine.close(); } catch { /* already closed */ } }
}

// ---- Recovery key text --------------------------------------------------------------------------------------------------
// The standard Matrix format: 0x8B 0x01, the 32-byte key, one parity byte, written in base58 in groups of four.
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const bytesToBase64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const base64ToBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export function formatRecoveryKey(key: Uint8Array): string {
  const buf = new Uint8Array(35); buf.set([0x8b, 0x01]); buf.set(key, 2);
  buf[34] = buf.slice(0, 34).reduce((p, c) => p ^ c, 0);
  let n = 0n; for (const b of buf) n = (n << 8n) | BigInt(b);
  let out = ""; while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b === 0) out = ALPHABET[0] + out; else break; }
  return out.replace(/(.{4})/g, "$1 ").trim();
}

export function parseRecoveryKey(text: string): Uint8Array {
  const s = text.replace(/\s+/g, "");
  let n = 0n;
  for (const ch of s) { const i = ALPHABET.indexOf(ch); if (i < 0) throw new Error("That isn't a recovery key"); n = n * 58n + BigInt(i); }
  const bytes: number[] = []; while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch === ALPHABET[0]) bytes.unshift(0); else break; }
  const buf = Uint8Array.from(bytes);
  if (buf.length !== 35 || buf[0] !== 0x8b || buf[1] !== 0x01 || buf.slice(0, 34).reduce((p, c) => p ^ c, 0) !== buf[34]) throw new Error("That recovery key has a typo or is incomplete");
  return buf.slice(2, 34);
}

/** JSON with sorted keys and no spaces, the form Matrix signs. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as J).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as J)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
