package app.pager.android

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.matrix.rustcomponents.sdk.crypto.BackupRecoveryKey
import org.matrix.rustcomponents.sdk.crypto.DeviceLists
import org.matrix.rustcomponents.sdk.crypto.EncryptionSettings
import org.matrix.rustcomponents.sdk.crypto.EventEncryptionAlgorithm
import org.matrix.rustcomponents.sdk.crypto.HistoryVisibility
import org.matrix.rustcomponents.sdk.crypto.OlmMachine
import org.matrix.rustcomponents.sdk.crypto.ProgressListener
import org.matrix.rustcomponents.sdk.crypto.Request
import org.matrix.rustcomponents.sdk.crypto.RequestType
import uniffi.matrix_sdk_crypto.DecryptionSettings
import uniffi.matrix_sdk_crypto.TrustRequirement
import java.io.File
import java.net.URLEncoder

/**
 * End-to-end encryption (Matrix Olm/Megolm) for Android, using the matrix-rust-sdk crypto library: the same one the web app uses.
 * This class is the glue: it feeds sync data in, sends the library's own requests (keys, to-device messages), decrypts incoming
 * events and encrypts outgoing ones. It knows nothing about the rest of the app.
 */
class E2ee private constructor(
    private val machine: OlmMachine,
    private val tx: suspend (method: String, path: String, body: JsonElement?) -> JsonObject,
    val userId: String,
    val deviceId: String,
    private val logFile: File,
) {
    /** Called when a key arrives that may unlock messages we could not read before. */
    var onKeys: ((List<String>) -> Unit)? = null
    @Volatile private var closed = false
    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
    private val trust get() = DecryptionSettings(TrustRequirement.UNTRUSTED)

    companion object {
        suspend fun create(context: Context, tx: suspend (String, String, JsonElement?) -> JsonObject, userId: String, deviceId: String): E2ee = withContext(Dispatchers.IO) {
            val dir = File(context.filesDir, "e2ee/" + (userId + "_" + deviceId).replace(Regex("[^A-Za-z0-9._-]"), "_")).apply { mkdirs() }
            E2ee(OlmMachine(userId, deviceId, dir.path, null), tx, userId, deviceId, File(context.filesDir, "e2ee-problems.log"))
        }

        /** JSON with sorted keys and no spaces, the form Matrix signs. */
        fun canonicalJson(v: JsonElement): String = when (v) {
            is JsonObject -> v.entries.sortedBy { it.key }.joinToString(",", "{", "}") { "${JsonPrimitive(it.key)}:${canonicalJson(it.value)}" }
            is JsonArray -> v.joinToString(",", "[", "]") { canonicalJson(it) }
            else -> v.toString()
        }
    }

    // ---- Requests the library wants sent ---------------------------------------------------------------------------

    /** Sends everything the library has queued (key uploads, device queries, key sharing) and reports the answers back. */
    suspend fun pump() = pumpLock.withLock {
        if (closed) return@withLock
        for (round in 0 until 5) {
            val requests = withContext(Dispatchers.IO) { machine.outgoingRequests() }
            if (requests.isEmpty()) break
            for (r in requests) send(r)
        }
        if (!backupReplaced && withContext(Dispatchers.IO) { machine.backupEnabled() }) {
            for (i in 0 until 20) { if (backupReplaced) break; val r = withContext(Dispatchers.IO) { machine.backupRoomKeys() } ?: break; send(r) }
        }
    }
    /**
     * The server refused a save to this phone's backup because another device made a new one (it answers "Wrong room_keys version"). Saving to the old one
     * can never work again, and it was tried every ten minutes for days. It stops until the new recovery key is entered or a new backup is made here; the
     * settings screen asks for the key (see EncryptionStatus.keyChanged).
     */
    @Volatile private var backupReplaced = false
    /** One pump at a time: two that overlap both fetch the same waiting requests (a key upload, say) and send them twice, and the server refuses the second. */
    private val pumpLock = kotlinx.coroutines.sync.Mutex()

    private suspend fun send(r: Request) {
        if (closed) return
        val parsed = { s: String -> E2eeBodies.stripNulls(kotlinx.serialization.json.Json.parseToJsonElement(s)) }
        val (id, type, response) = try {
            when (r) {
                is Request.KeysUpload -> Triple(r.requestId, RequestType.KEYS_UPLOAD, tx("POST", "/_matrix/client/v3/keys/upload", parsed(r.body)))
                is Request.KeysQuery -> Triple(r.requestId, RequestType.KEYS_QUERY, tx("POST", "/_matrix/client/v3/keys/query", buildJsonObject {
                    put("timeout", 10000); putJsonObject("device_keys") { r.users.forEach { put(it, JsonArray(emptyList())) } }
                }))
                is Request.KeysClaim -> Triple(r.requestId, RequestType.KEYS_CLAIM, tx("POST", "/_matrix/client/v3/keys/claim", buildJsonObject {
                    put("timeout", 10000)
                    putJsonObject("one_time_keys") { r.oneTimeKeys.forEach { (u, devs) -> putJsonObject(u) { devs.forEach { (d, alg) -> put(d, alg) } } } }
                }))
                is Request.ToDevice -> Triple(r.requestId, RequestType.TO_DEVICE, tx("PUT", "/_matrix/client/v3/sendToDevice/${enc(r.eventType)}/${enc(r.requestId)}", E2eeBodies.toDevice(parsed(r.body))))
                is Request.SignatureUpload -> Triple(r.requestId, RequestType.SIGNATURE_UPLOAD, tx("POST", "/_matrix/client/v3/keys/signatures/upload", parsed(r.body)))
                is Request.KeysBackup -> Triple(r.requestId, RequestType.KEYS_BACKUP, tx("PUT", "/_matrix/client/v3/room_keys/keys?version=${enc(r.version)}", buildJsonObject { put("rooms", parsed(r.rooms)) }))
                is Request.RoomMessage -> Triple(r.requestId, RequestType.ROOM_MESSAGE, tx("PUT", "/_matrix/client/v3/rooms/${enc(r.roomId)}/send/${enc(r.eventType)}/${enc(r.requestId)}", parsed(r.content)))
            }
        } catch (e: Exception) {
            if (r is Request.KeysBackup && e is ApiException && e.status == 403 && e.message.orEmpty().contains("room_keys version", ignoreCase = true)) {
                if (!backupReplaced) note("the backup was replaced on another device: saving to it stops until the new recovery key is entered here")
                backupReplaced = true; return
            }
            if (e !is kotlinx.coroutines.CancellationException) noteRequest(r::class.java.simpleName, e); return /* the library will offer the request again */
        }
        runCatching { withContext(Dispatchers.IO) { machine.markRequestAsSent(id, type, response.toString()) } }
    }

    private val failedAt = HashMap<String, Long>()
    /** A request the library wants sent failed. It offers it again, so say so only now and then: a key upload the server keeps refusing is the kind of thing that leaves messages locked. */
    private fun noteRequest(name: String, e: Exception) {
        if (closed) return
        val msg = (e.message ?: e::class.java.simpleName).take(120); val key = name + msg; val now = System.currentTimeMillis()
        if (now - (failedAt[key] ?: 0L) < 600_000) return
        failedAt[key] = now
        note("could not send $name: $msg")
    }

    // ---- Sync ---------------------------------------------------------------------------------------------------------

    /** Hands the encryption parts of a /sync response to the library. Call before decrypting that response's events. */
    suspend fun receiveSync(sync: JsonObject) {
        val toDevice = (sync["to_device"] as? JsonObject)?.get("events") ?: JsonArray(emptyList())
        val lists = (sync["device_lists"] as? JsonObject)
        fun strings(e: JsonElement?) = (e as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } ?: emptyList()
        val counts = (sync["device_one_time_keys_count"] as? JsonObject)?.mapValues { (it.value as? JsonPrimitive)?.intOrNull ?: 0 } ?: emptyMap()
        val fallback = strings(sync["device_unused_fallback_key_types"] ?: sync["org.matrix.msc2732.device_unused_fallback_key_types"]).takeIf { sync.containsKey("device_unused_fallback_key_types") || sync.containsKey("org.matrix.msc2732.device_unused_fallback_key_types") }
        val batch = (sync["next_batch"] as? JsonPrimitive)?.contentOrNull ?: ""
        val lists2 = DeviceLists(strings(lists?.get("changed")), strings(lists?.get("left")))
        val changes = try {
            withContext(Dispatchers.IO) { machine.receiveSyncChanges(E2eeBodies.syncToDevice(toDevice), lists2, counts, fallback, batch, trust) }
        } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            // One event the library cannot read must not hold back the rest (the keys in them are never sent again): give them over one at a time.
            val events = (toDevice as? JsonArray) ?: throw e
            if (events.size <= 1 && e !is org.matrix.rustcomponents.sdk.crypto.CryptoStoreException) throw e
            val infos = ArrayList<org.matrix.rustcomponents.sdk.crypto.RoomKeyInfo>()
            var bad = 0; var first = true
            for (ev in events) {
                try {
                    val one = withContext(Dispatchers.IO) { machine.receiveSyncChanges(E2eeBodies.syncToDevice(JsonArray(listOf(ev))), if (first) lists2 else DeviceLists(emptyList(), emptyList()), if (first) counts else emptyMap(), if (first) fallback else null, batch, trust) }
                    infos += one.roomKeyInfos; first = false
                } catch (x: kotlinx.coroutines.CancellationException) { throw x } catch (x: Exception) {
                    bad++
                    val t = ((ev as? JsonObject)?.get("type") as? JsonPrimitive)?.contentOrNull ?: "?"
                    note("a key message the library cannot read was skipped: type $t, ${x::class.java.simpleName}: ${x.message.orEmpty().take(80)}")
                }
            }
            if (bad == events.size && events.isNotEmpty() && first) { // nothing at all went in: report the original failure so the update is tried again
                withContext(Dispatchers.IO) { runCatching { machine.receiveSyncChanges(E2eeBodies.syncToDevice(null), lists2, counts, fallback, batch, trust) } }
                throw e
            }
            org.matrix.rustcomponents.sdk.crypto.SyncChangesResult(emptyList(), infos)
        }
        pump()
        val rooms = changes.roomKeyInfos.map { it.roomId }.distinct()
        if (rooms.isNotEmpty()) onKeys?.invoke(rooms)
    }

    // ---- Reading ------------------------------------------------------------------------------------------------------

    /** Decrypts one m.room.encrypted event. Returns the readable event, or null if we do not have the key (yet). */
    suspend fun decrypt(roomId: String, event: JsonObject): JsonObject? {
        if ((event["type"] as? JsonPrimitive)?.contentOrNull != "m.room.encrypted") return event
        val id = (event["event_id"] as? JsonPrimitive)?.contentOrNull.orEmpty()
        return try {
            val clear = withContext(Dispatchers.IO) { machine.decryptRoomEvent(event.toString(), roomId, false, false, trust) }
            val c = kotlinx.serialization.json.Json.parseToJsonElement(clear.clearEvent).jsonObject
            // Keep the envelope (id, sender, time, relations) and take what was hidden: the real type and content.
            locked.remove(id)
            JsonObject(event + mapOf("type" to (c["type"] ?: JsonPrimitive("m.room.message")), "content" to (c["content"] ?: JsonObject(emptyMap())), "pagerEncrypted" to JsonPrimitive(true)))
        } catch (e: Exception) {
            val noSession = ((event["content"] as? JsonObject)?.get("session_id") as? JsonPrimitive)?.contentOrNull.isNullOrEmpty()
            val why = when {
                // A message marked encrypted with no key session and no algorithm (some bridges send these) is not a normal encrypted message: no key will ever open it.
                // It was filed as "the key is here but does not fit", which looked like a fault in this phone's keys. Same words as the desktop app.
                noSession && e is org.matrix.rustcomponents.sdk.crypto.DecryptionException.Megolm -> "cannot be read: it has no key session, so it is not a normal encrypted message"
                e is org.matrix.rustcomponents.sdk.crypto.DecryptionException.MissingRoomKey -> e.withheldCode?.let { "the sender kept the key back ($it)" } ?: "the key never arrived"
                e is org.matrix.rustcomponents.sdk.crypto.DecryptionException.Megolm -> "the key is here but does not fit (${e.error.take(60)})"
                else -> "${e::class.java.simpleName}: ${e.message.orEmpty().take(60)}"
            }
            val session = ((event["content"] as? JsonObject)?.get("session_id") as? JsonPrimitive)?.contentOrNull.orEmpty()
            val old = locked[id]
            locked[id] = Locked(roomId, session, why, old?.since ?: System.currentTimeMillis())
            if (old?.reason != why) note("$why  event ${id.take(12)}  session ${session.take(10)}  room ${roomId.take(14)}")
            null
        }
    }

    class Locked(val room: String, val session: String, val reason: String, val since: Long)
    private fun stamp() = java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US).format(java.util.Date())
    /** Kept in a file so it is still there after the app restarts, and after the message has long since unlocked. */
    fun note(line: String) { AppLog.crumb("encryption", line); val line = "${stamp()}  $line"; runCatching { if (logFile.length() > 64_000) logFile.writeText(logFile.readLines().takeLast(150).joinToString("\n", postfix = "\n")); logFile.appendText(line + "\n") } }
    fun problemLog(): List<String> = runCatching { logFile.readLines().takeLast(150) }.getOrDefault(emptyList())
    /** One line for each message that is still locked. */
    fun lockedLines(): List<String> = locked.entries.sortedBy { it.value.since }.map { "event ${it.key.take(14)}  room ${it.value.room.take(18)}  session ${it.value.session.take(12)}  since ${java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.US).format(java.util.Date(it.value.since))}  ${it.value.reason}" }

    /** Why each message that could not be read is still locked (by event id): the most useful clue when keys go missing. */
    private val locked = java.util.concurrent.ConcurrentHashMap<String, Locked>()
    fun whyLocked(): String = locked.values.map { it.reason }.groupingBy { it }.eachCount().entries.sortedByDescending { it.value }.take(3).joinToString("; ") { "${it.key} ×${it.value}" }

    // ---- Writing ------------------------------------------------------------------------------------------------------

    /**
     * Gets a page ready to send in before you type: learns everyone's devices, sets up the secure channels and shares the room key. The first message
     * of a visit used to do all of this while the clock showed, which on a page with many devices (WhatsApp, with your old devices too) took a while.
     */
    suspend fun prepare(roomId: String, members: List<String>) {
        withContext(Dispatchers.IO) { machine.updateTrackedUsers(members) }
        pump()
        withContext(Dispatchers.IO) { machine.getMissingSessions(members) }?.let { send(it) }
        val settings = EncryptionSettings(EventEncryptionAlgorithm.MEGOLM_V1_AES_SHA2, 604_800_000uL, 100uL, HistoryVisibility.SHARED, false, false)
        withContext(Dispatchers.IO) { machine.shareRoomKey(roomId, members, settings) }.forEach { send(it) }
    }

    /** Encrypts an event for a room. [members] is everyone in the room, so their devices all get the key. */
    suspend fun encrypt(roomId: String, type: String, content: JsonObject, members: List<String>): JsonObject {
        withContext(Dispatchers.IO) { machine.updateTrackedUsers(members) }
        pump() // learn their devices
        withContext(Dispatchers.IO) { machine.getMissingSessions(members) }?.let { send(it) }
        val settings = EncryptionSettings(EventEncryptionAlgorithm.MEGOLM_V1_AES_SHA2, 604_800_000uL, 100uL, HistoryVisibility.SHARED, false, false) // the bridges' devices are not cross-signed, and they are the ones we write to
        withContext(Dispatchers.IO) { machine.shareRoomKey(roomId, members, settings) }.forEach { send(it) }
        val encrypted = withContext(Dispatchers.IO) { machine.encrypt(roomId, type, content.toString()) }
        return kotlinx.serialization.json.Json.parseToJsonElement(encrypted).jsonObject
    }

    // ---- Recovery key (online key backup) -------------------------------------------------------------------------
    // Your message keys are copied, themselves encrypted, to your server. Only the recovery key can open that copy, so a new device
    // (or a reinstall) with the recovery key gets its history back, and the server learns nothing.

    suspend fun backupVersion(): Pair<String, String>? = try {
        val v = tx("GET", "/_matrix/client/v3/room_keys/version", null)
        val version = (v["version"] as? JsonPrimitive)?.contentOrNull
        val pub = ((v["auth_data"] as? JsonObject)?.get("public_key") as? JsonPrimitive)?.contentOrNull
        if (version != null && pub != null) version to pub else null
    } catch (_: Exception) { null }

    suspend fun backupOn(): Boolean = withContext(Dispatchers.IO) { machine.backupEnabled() }

    /** The recovery key this phone is saving to, as the text people keep (null when it has none). */
    suspend fun currentRecoveryKey(): String? = try { withContext(Dispatchers.IO) { machine.getBackupKeys()?.recoveryKey()?.toBase58() }?.let(::spaced) } catch (_: Exception) { null }

    // The master password's locked copy of the recovery key lives in the account (see KeyVault.kt). Clearing it writes an empty one: Matrix has no delete for account data.
    // (Asked for at most once a minute: the status screen refreshes often, and an account without a master password answers 404 every time.)
    private var vaultSeen: Pair<Long, JsonObject?>? = null
    suspend fun getVault(fresh: Boolean = false): JsonObject? {
        vaultSeen?.let { (at, v) -> if (!fresh && System.currentTimeMillis() - at < 60_000) return v }
        val v = try { tx("GET", "/_matrix/client/v3/user/${enc(userId)}/account_data/${KeyVault.TYPE}", null) } catch (_: Exception) { null }
        vaultSeen = System.currentTimeMillis() to v; return v
    }
    suspend fun putVault(v: JsonObject) { tx("PUT", "/_matrix/client/v3/user/${enc(userId)}/account_data/${KeyVault.TYPE}", v); vaultSeen = System.currentTimeMillis() to v }

    /** The backup version this phone is saving to (null when unknown). It differs from the server's when another device made a new recovery key. */
    suspend fun localBackupVersion(): String? = try { withContext(Dispatchers.IO) { machine.getBackupKeys()?.backupVersion() } } catch (_: Exception) { null }

    /**
     * Does the server hold the same device key we do? If not (the app's key store was reset while the sign-in survived), the bridges
     * encrypt to a key this phone no longer has and every new message says "waiting for the key". Null when we could not ask.
     */
    suspend fun serverKeyMatches(): Boolean? = try {
        val r = tx("POST", "/_matrix/client/v3/keys/query", buildJsonObject { put("timeout", 10000); putJsonObject("device_keys") { put(userId, JsonArray(listOf(JsonPrimitive(deviceId)))) } })
        val mine = (((r["device_keys"] as? JsonObject)?.get(userId) as? JsonObject)?.get(deviceId) as? JsonObject)
        val theirs = ((mine?.get("keys") as? JsonObject)?.get("ed25519:$deviceId") as? JsonPrimitive)?.contentOrNull
        if (theirs == null) null else theirs == fingerprint()
    } catch (_: Exception) { null }

    fun fingerprint(): String = machine.identityKeys()["ed25519"].orEmpty()

    /**
     * Starts over: deletes the backup on the server (the saved copy of every old key goes with it) and makes a new one with a new recovery key.
     * This phone keeps the keys it holds and saves them to the new backup; every other device is asked for the new key the next time it looks.
     */
    suspend fun resetBackup(): String {
        backupVersion()?.let { (version, _) -> tx("DELETE", "/_matrix/client/v3/room_keys/version/${enc(version)}", null) }
        return createBackup()
    }

    /** Starts a new backup and returns the recovery key to show the person once. */
    suspend fun createBackup(): String {
        val key = withContext(Dispatchers.IO) { BackupRecoveryKey() }
        val pub = key.megolmV1PublicKey()
        val authData = buildJsonObject { put("public_key", pub.publicKey) }
        val signatures = withContext(Dispatchers.IO) { machine.sign(canonicalJson(authData)) }
        val created = tx("POST", "/_matrix/client/v3/room_keys/version", buildJsonObject {
            put("algorithm", "m.megolm_backup.v1.curve25519-aes-sha2")
            putJsonObject("auth_data") { put("public_key", pub.publicKey); putJsonObject("signatures") { signatures.forEach { (u, m) -> putJsonObject(u) { m.forEach { (id, s) -> put(id, s) } } } } }
        })
        val version = (created["version"] as? JsonPrimitive)?.contentOrNull ?: throw java.io.IOException("The server did not start a backup")
        // A new backup starts empty: turn the old one off so every key this device has is saved again under the new key.
        withContext(Dispatchers.IO) { machine.disableBackup(); machine.saveRecoveryKey(key, version); machine.enableBackupV1(pub, version) }; backupReplaced = false
        pump()
        return spaced(key.toBase58())
    }

    /** Reads the backup with a recovery key, imports every key into this device, and keeps saving to that backup. Returns how many keys came back. */
    suspend fun restoreBackup(recoveryKey: String, onProgress: (Int, Int) -> Unit = { _, _ -> }): Int {
        val key = try { withContext(Dispatchers.IO) { BackupRecoveryKey.fromBase58(recoveryKey.filterNot { it.isWhitespace() }) } } catch (_: Exception) { throw java.io.IOException("That recovery key has a typo or is incomplete") }
        val (version, serverPublic) = backupVersion() ?: throw java.io.IOException("There is no backup to restore from")
        val pub = key.megolmV1PublicKey()
        if (pub.publicKey != serverPublic) throw java.io.IOException("That recovery key doesn't match this account's backup")
        val data = tx("GET", "/_matrix/client/v3/room_keys/keys?version=${enc(version)}", null)
        var total = 0
        val rooms = buildJsonObject {
            (data["rooms"] as? JsonObject)?.forEach { (roomId, room) ->
                val sessions = ((room as? JsonObject)?.get("sessions") as? JsonObject) ?: return@forEach
                val out = buildJsonObject {
                    sessions.forEach { (sessionId, s) ->
                        val sd = ((s as? JsonObject)?.get("session_data") as? JsonObject) ?: return@forEach
                        val eph = (sd["ephemeral"] as? JsonPrimitive)?.contentOrNull; val mac = (sd["mac"] as? JsonPrimitive)?.contentOrNull; val ct = (sd["ciphertext"] as? JsonPrimitive)?.contentOrNull
                        if (eph == null || mac == null || ct == null) return@forEach
                        val clear = runCatching { key.decryptV1(eph, mac, ct) }.getOrNull() ?: return@forEach
                        put(sessionId, kotlinx.serialization.json.Json.parseToJsonElement(clear)); total++
                    }
                }
                if (out.isNotEmpty()) put(roomId, out)
            }
        }
        val listener = object : ProgressListener { override fun onProgress(progress: Int, total: Int) = onProgress(progress, total) }
        val result = withContext(Dispatchers.IO) { machine.importRoomKeysFromBackup(E2eeBodies.backupToExport(rooms).toString(), version, listener) }
        withContext(Dispatchers.IO) { machine.saveRecoveryKey(key, version); machine.enableBackupV1(pub, version) }; backupReplaced = false
        pump()
        val rooms2 = result.keys.keys.toList()
        if (rooms2.isNotEmpty()) onKeys?.invoke(rooms2)
        return total
    }

    /** True when every bridge bot among [bots] has encryption keys on the server, so it can read and write encrypted messages. */
    suspend fun botsCanEncrypt(bots: List<String>): Boolean {
        if (bots.isEmpty()) return true
        val r = tx("POST", "/_matrix/client/v3/keys/query", buildJsonObject { put("timeout", 10000); putJsonObject("device_keys") { bots.forEach { put(it, JsonArray(emptyList())) } } })
        val keys = r["device_keys"] as? JsonObject
        return bots.all { ((keys?.get(it) as? JsonObject)?.size ?: 0) > 0 }
    }

    /**
     * Asks the recovery backup for the key to one message we could not read. Other devices of yours save the keys they receive to the
     * backup, so a phone that was off, or newer than the message, can still get it. Returns true if a key was fetched.
     */
    suspend fun fetchKeyFromBackup(roomId: String, sessionId: String): Boolean = try {
        val stored = withContext(Dispatchers.IO) { machine.getBackupKeys() } ?: return false
        val key = stored.recoveryKey()
        val version = stored.backupVersion()
        val data = tx("GET", "/_matrix/client/v3/room_keys/keys/${enc(roomId)}/${enc(sessionId)}?version=${enc(version)}", null)
        val sd = data["session_data"] as? JsonObject ?: return false
        fun field(k: String) = (sd[k] as? JsonPrimitive)?.contentOrNull
        val clear = key.decryptV1(field("ephemeral") ?: return false, field("mac") ?: return false, field("ciphertext") ?: return false)
        val export = E2eeBodies.backupToExport(buildJsonObject { putJsonObject(roomId) { put(sessionId, kotlinx.serialization.json.Json.parseToJsonElement(clear)) } })
        val listener = object : ProgressListener { override fun onProgress(progress: Int, total: Int) {} }
        withContext(Dispatchers.IO) { machine.importRoomKeysFromBackup(export.toString(), version, listener) }
        true
    } catch (_: Exception) { false }

    // ---- Key file (a second way back in) ------------------------------------------------------------------------
    // Every message key this device has, scrambled with a passphrase you choose, as text you can store anywhere. If the recovery key is
    // ever lost, this file and its passphrase read your history; and it works without the server.

    suspend fun exportKeys(passphrase: String): String = withContext(Dispatchers.IO) { machine.exportRoomKeys(passphrase, 200_000) }

    /** Reads a key file made by exportKeys (or by Element). Returns how many keys were new to this device. */
    suspend fun importKeys(text: String, passphrase: String): Int {
        val listener = object : ProgressListener { override fun onProgress(progress: Int, total: Int) {} }
        val result = try { withContext(Dispatchers.IO) { machine.importRoomKeys(text.trim(), passphrase, listener) } }
        catch (_: Exception) { throw java.io.IOException("That passphrase doesn't open this file, or the file is damaged") }
        pump() // new keys also go into the backup
        val rooms = result.keys.keys.toList()
        if (rooms.isNotEmpty()) onKeys?.invoke(rooms)
        return result.imported.toInt()
    }

    private fun spaced(s: String) = if (s.contains(' ')) s else s.chunked(4).joinToString(" ")

    fun close() { closed = true; runCatching { machine.close() } }
}
