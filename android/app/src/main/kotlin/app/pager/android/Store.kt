package app.pager.android

import kotlinx.serialization.json.longOrNull
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.sample
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.builtins.nullable
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.decodeFromStream
import kotlinx.serialization.json.encodeToStream
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add
import java.io.File
import java.util.UUID

data class Session(val baseUrl: String, val token: String, val userId: String)

@Serializable
private data class Cache(val userId: String, val since: String?, val chats: Map<String, ChatState>)

@Serializable
data class Star(val roomId: String, val eventId: String, val chat: String, val sender: String, val text: String, val ts: Long)

@Serializable
data class Scheduled(val delayId: String, val roomId: String, val chat: String, val text: String, val whenMs: Long)

/** Process-wide state: the signed-in session, all chats, and the sync loop that keeps them current. */
class Store(private val context: Context) {
    init { Names.init(context); ChatSounds.init(context) }
    private val prefs = context.getSharedPreferences("pager", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    val http = Http(prefs.getString("baseUrl", "") ?: "")
    val pager = PagerApi(http)
    private val _import = MutableStateFlow<ImportJob?>(prefs.getString("importJob", null)?.let { runCatching { kotlinx.serialization.json.Json.decodeFromString<ImportJob>(it) }.getOrNull() })
    /** The bridge import in flight (only one at a time), or null. */
    val importJob: StateFlow<ImportJob?> = _import.asStateFlow()
    private val recentAlerts = object : LinkedHashMap<String, Unit>() { override fun removeEldestEntry(e: MutableMap.MutableEntry<String, Unit>?) = size > 300 }
    /** False when this exact message (same page, sender, text and time) has already been alerted for. */
    // --- Alerts ---

    /** A short look at the newest message of a pinned page, shown over its picture in the pin grid for a few seconds. */
    data class Glance(val text: String, val at: Long)
    private val _glances = MutableStateFlow<Map<String, Glance>>(emptyMap())
    val glances: StateFlow<Map<String, Glance>> = _glances.asStateFlow()
    private fun glance(m: Incoming, text: String) {
        val g = Glance(text.replace('\n', ' ').trim().take(60), System.currentTimeMillis())
        _glances.update { it + (m.roomId to g) }
        scope.launch { delay(7_000); _glances.update { cur -> if (cur[m.roomId] === g) cur - m.roomId else cur } }
    }

    private val heldAlerts = java.util.concurrent.ConcurrentHashMap<String, Pair<Incoming, Job>>()
    /** Keeps the alert for an unreadable message until it can be read; if the key does not come in time, it still alerts, with no words of its own. */
    private fun holdAlert(m: Incoming) {
        val id = m.msgId ?: return
        if (heldAlerts.containsKey(id)) return
        heldAlerts[id] = m to scope.launch { delay(90_000); releaseAlert(id, null) }
    }
    /** The key came (with the message's words), or time ran out (no words): make the alert now, by the same rules as any other. */
    fun releaseAlert(id: String?, text: String?) {
        val (m, job) = (id?.let { heldAlerts.remove(it) }) ?: return
        job.cancel()
        alertFor(m.copy(locked = false, text = text ?: "New message"))
    }

    /** What a message does when it arrives: a small sound in the page you are in; a sound (and a pop-up, and a glance at a pin) in the app on another page; else a notification. */
    private fun alertFor(m: Incoming) {
        val st = settings.value; val muted = _muted.value
        val cal = java.util.Calendar.getInstance()
        val nowMin = cal.get(java.util.Calendar.HOUR_OF_DAY) * 60 + cal.get(java.util.Calendar.MINUTE)
        val day = cal.get(java.util.Calendar.DAY_OF_WEEK) - 1
        val c = _chats.value[m.roomId]
        if (appInForeground && isOpenRoom(m.roomId)) { if (st.convoSounds) ChatSounds.play(if (m.reaction) st.reactionSound else st.receiveSound, st.convoSoundVolume); return }
        // The settings of a contact are the same on all of their chats: another number, another network, merged or not.
        val same = listOf(m.roomId) + siblingsOf(m.roomId)
        val d = NotifyPolicy.decide(m, quiet = same.any { it in muted || _chats.value[it]?.lowPriority == true }, pinned = c?.pinned == true, nowMin = nowMin, day = day, s = st, chatPrefs = chatNotifPrefs(m.roomId))
        if (!d.show) return
        if (appInForeground) {
            // In the app but on another page the alert sound always plays (over music too), whatever the sounds-inside-a-page switch says.
            if (!d.silent) ChatSounds.playAlert(st, if (m.reaction) st.reactionSound else st.receiveSound)
            val shown = m.copy(silent = d.silent, preview = d.preview)
            if (c?.pinned == true || same.any { _chats.value[it]?.pinned == true }) glance(m, when (d.preview) { "hidden" -> "New message"; "sender" -> m.sender; else -> if (m.isGroup) "${m.sender}: ${m.text}" else m.text })
            if (st.inAppPopups && firstTimeSeen(shown)) _inApp.tryEmit(shown)
            return
        }
        val out = m.copy(silent = d.silent, preview = d.preview)
        // The same message can reach us more than once (a refetched page, two sync passes); alert for it only once.
        // Posted from here, not handed to the sync service through a flow: with nobody listening at that moment (the service was just restarted) the alert would be lost.
        if (firstTimeSeen(out)) { _incoming.tryEmit(out); Notifier.show(context, this, out) }
    }

    private fun firstTimeSeen(m: Incoming): Boolean = synchronized(recentAlerts) {
        val key = "${m.roomId}|${m.sender}|${m.text}|${if (m.reaction) m.ts / 5000 else m.ts}"
        if (recentAlerts.containsKey(key)) false else { recentAlerts[key] = Unit; true }
    }

    fun setImport(job: ImportJob?) {
        _import.value = job
        prefs.edit().apply { if (job == null) remove("importJob") else putString("importJob", kotlinx.serialization.json.Json.encodeToString(ImportJob.serializer(), job)) }.apply()
    }
    /** Keeps the running import up to date by counting the chats and messages its network has delivered. */
    private fun watchImport() {
        scope.launch {
            while (isActive) {
                delay(5_000)
                val j = _import.value ?: continue
                if (!j.busy || j.phase == "choosing") continue
                val mine = _chats.value.values.filter { it.network == j.network }
                val next = j.advance(maxOf(0, mine.size - j.baseChats), mine.sumOf { it.messages.size }, System.currentTimeMillis())
                if (next != j) setImport(next)
            }
        }
    }
    private val _isAdmin = MutableStateFlow(false)
    /** This account is an administrator of the server. */
    val isAdmin: StateFlow<Boolean> = _isAdmin.asStateFlow()
    val matrix = MatrixApi(http)
    val media = MediaLoader(context, http).also { it.lowData = { settings.value.lowData }; it.lowEnd = { settings.value.lowEnd } }
    val audio = AudioController(media)
    val autoSave = AutoSave(context, scope, media)
    val transcripts = Transcripts(context, http, media)
    val settings = SettingsStore(context)
    val reminders = Reminders(context)
    private val cacheFile = File(context.filesDir, "chats.json")
    private val cacheSerializer = Cache.serializer()

    private val _session = MutableStateFlow<Session?>(null)
    val session: StateFlow<Session?> = _session.asStateFlow()
    private val _chats = MutableStateFlow<Map<String, ChatState>>(emptyMap())
    val chats: StateFlow<Map<String, ChatState>> = _chats.asStateFlow()
    private val _synced = MutableStateFlow(false)
    val synced: StateFlow<Boolean> = _synced.asStateFlow()
    private val _muted = MutableStateFlow<Set<String>>(emptySet())
    val muted: StateFlow<Set<String>> = _muted.asStateFlow()
    private val _incoming = MutableSharedFlow<Incoming>(extraBufferCapacity = 64)
    val incoming: SharedFlow<Incoming> = _incoming
    /** Messages for another page while the app is open: shown as a pop-up at the top of the screen (see InAppBanner). */
    private val _inApp = MutableSharedFlow<Incoming>(extraBufferCapacity = 16)
    val inApp: SharedFlow<Incoming> = _inApp

    // Small things kept on the device.
    private val _drafts = MutableStateFlow(readJson("drafts", MapSerializer(String.serializer(), String.serializer()), emptyMap()))
    val drafts: StateFlow<Map<String, String>> = _drafts.asStateFlow()
    private val _stars = MutableStateFlow(readJson("stars", ListSerializer(Star.serializer()), emptyList()))
    val stars: StateFlow<List<Star>> = _stars.asStateFlow()
    private val _scheduled = MutableStateFlow(readJson("scheduled", ListSerializer(Scheduled.serializer()), emptyList()))
    val scheduled: StateFlow<List<Scheduled>> = _scheduled.asStateFlow()
    private val _favoriteGifs = MutableStateFlow(readJson("favoriteGifs", kotlinx.serialization.builtins.ListSerializer(Gif.serializer()), emptyList()))
    /** GIFs you starred, saved in your account so every device has them. */
    val favoriteGifs: StateFlow<List<Gif>> = _favoriteGifs.asStateFlow()
    private val _userStickers = MutableStateFlow(readJson("userStickers", StickerPack.serializer().nullable, null))
    val userStickers: StateFlow<StickerPack?> = _userStickers.asStateFlow()
    val gifs = GifClient(http.client)
    private val muteUntil = MutableStateFlow(readJson("muteUntil", MapSerializer(String.serializer(), Long.serializer()), emptyMap()))
    private val _bridges = MutableStateFlow<List<Network>>(emptyList())
    val bridges: StateFlow<List<Network>> = _bridges.asStateFlow()

    @Volatile var appInForeground = false
    // You are really at the phone: the app is on screen and you touched it in the last two minutes. An app left open on a table does not read for you.
    private val _interacting = MutableStateFlow(false)
    val interacting: StateFlow<Boolean> = _interacting
    val attended get() = appInForeground && _interacting.value
    private val idleHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val goIdle = Runnable { _interacting.value = false }
    fun touch() { idleHandler.removeCallbacks(goIdle); _interacting.value = true; idleHandler.postDelayed(goIdle, 120_000) }
    fun untouch() { idleHandler.removeCallbacks(goIdle); _interacting.value = false }
    /** The page you are looking at: sending and receiving make a little sound there (and only there). */
    @Volatile var openRoom: String? = null
    /** True when [roomId] is the page on screen, or is shown merged with it (one conversation across several networks). */
    private fun isOpenRoom(roomId: String): Boolean { val o = openRoom ?: return false; return o == roomId || Links.groupOf(_links.value, o)?.contains(roomId) == true }
    private var syncJob: Job? = null
    /** When the last update from the server arrived. The long wait for news returns every half minute or so, so a long silence means sync has stopped. */
    @Volatile private var lastSyncOk = 0L

    /** Called every few minutes by the watchdog (and when the app opens): starts sync again if it has stopped or gone quiet, so notifications keep coming. */
    /** Debug builds only (see src/debug): made-up chats and no server, so screens can be previewed on an emulator. Never set in a release build. */
    @Volatile var demo = false
    fun loadDemo(s: Session, chats: Map<String, ChatState>) { demo = true; _session.value = s; _chats.value = chats }

    /** How long since the last update from the server arrived (0 when none has yet). */
    fun syncAgeMs(): Long = if (lastSyncOk == 0L) 0L else System.currentTimeMillis() - lastSyncOk

    /** [force]: the network has just come back or changed, so a request waiting on the old connection is cut short and sync starts again at once. */
    fun ensureSyncing(force: Boolean = false) {
        if (demo) return
        val s = _session.value ?: return
        val quiet = force || (lastSyncOk > 0 && System.currentTimeMillis() - lastSyncOk > 150_000)
        if (syncJob?.isActive == true && !quiet) return
        android.util.Log.i("Pager", "sync was ${if (quiet) "quiet" else "stopped"}: starting it again")
        syncJob?.cancel()
        syncJob = scope.launch { if (e2ee == null) kotlinx.coroutines.withTimeoutOrNull(90_000) { startE2ee(s) }; syncLoop(s) }
    }
    private var since: String? = null
    /** The sync position the chats in [_chats] are up to date with; saved together with them. */
    private var chatsSince: String? = null
    private val cacheLock = Any()
    private val loadingOlder = HashSet<String>()
    private val previews = HashMap<String, LinkPreview?>()
    private var lastTyping = 0L

    private fun <T> readJson(key: String, ser: kotlinx.serialization.KSerializer<T>, default: T): T =
        runCatching { json.decodeFromString(ser, prefs.getString("local.$key", null) ?: return default) }.getOrDefault(default)

    private fun <T> writeJson(key: String, ser: kotlinx.serialization.KSerializer<T>, value: T) {
        prefs.edit().putString("local.$key", json.encodeToString(ser, value)).apply()
    }

    /** The inbox list, computed off the main thread whenever chats or settings change. */
    private data class InboxInputs(val chats: Map<String, ChatState>, val muted: Set<String>, val s: Session?, val drafts: Map<String, String>, val st: AppSettings)
    private val _links = MutableStateFlow(readJson("links", kotlinx.serialization.serializer<List<List<String>>>(), emptyList()))
    val links: StateFlow<List<List<String>>> = _links.asStateFlow()
    /** Linked chats you chose to look at one network at a time (not saved): the rest show merged. */
    private val _solo = MutableStateFlow(setOf<String>())
    val solo: StateFlow<Set<String>> = _solo.asStateFlow()
    fun setSolo(roomId: String, on: Boolean) {
        val group = Links.groupOf(_links.value, roomId) ?: listOf(roomId)
        _solo.value = if (on) _solo.value + roomId else _solo.value - group.toSet()
    }
    /** The chat as the screen shows it: a person on several networks reads as one conversation, unless you picked a single network. */
    fun chatMerged(roomId: String): Flow<ChatState?> = combine(_chats, _links, _solo) { chats, links, solo ->
        // Only the chats of this person matter: compare them by identity so a message in some other chat does no work here.
        val ids = if (roomId in solo) listOf(roomId) else Links.groupOf(links, roomId)?.filter { it in chats } ?: listOf(roomId)
        Triple(roomId in solo, links, ids.mapNotNull { chats[it] })
    }.distinctUntilChanged { a, b -> a.first == b.first && a.second === b.second && a.third.size == b.third.size && a.third.indices.all { a.third[it] === b.third[it] } }
        .map { (solo, links, group) -> if (solo || group.size < 2) group.firstOrNull { it.id == roomId } ?: group.firstOrNull() else Links.buildMerged(group.associateBy { it.id }, links, roomId) ?: group.firstOrNull { it.id == roomId } }
    /** In a merged view a message may belong to another chat of the same person: find the chat that has it. */
    fun roomFor(roomId: String, eventId: String): String {
        if (_chats.value[roomId]?.messages?.any { it.id == eventId } == true) return roomId
        return Links.groupOf(_links.value, roomId)?.firstOrNull { id -> _chats.value[id]?.messages?.any { it.id == eventId } == true } ?: roomId
    }
    val inbox: StateFlow<List<ChatSummary>> = combine(combine(_chats, _muted, _session, _drafts, settings.state) { a, b, c, d, e -> InboxInputs(a, b, c, d, e) }, Names.version, _links) { (chats, muted, s, drafts, st), _, links ->
        val me = s?.userId ?: ""
        chats.values.filter { !it.isBotRoom(me) && it.network !in st.hiddenNetworks }.map {
            val last = it.messages.lastOrNull()
            ChatSummary(
                it.id, SyncReducer.displayName(it, me), it.network, it.avatarMxc, it.preview, it.lastTs, it.unread + it.reactionUnread,
                it.markedUnread, it.pinned, it.archived, it.id in muted || (contacts()[it.id] ?: emptyList()).any { o -> o in muted }, it.isGroup, drafts[it.id]?.takeIf { d -> d.isNotBlank() },
                lowPriority = it.lowPriority, labels = it.labels, pinOrder = it.pinOrder ?: Double.MAX_VALUE,
                unanswered = last != null && last.sender != me, lastFromMe = last?.sender == me, typing = it.typing.isNotEmpty(), stories = it.isStories, faces = if (it.isGroup && it.avatarMxc == null) groupFaces(it, me) else emptyList(),
            )
        }.let { Links.merge(it, links) }.sortedWith(
            compareByDescending<ChatSummary> { it.pinned }.thenBy { if (it.pinned) it.pinOrder else 0.0 }
                .thenByDescending { st.sortUnreadFirst && (it.unread > 0 || it.markedUnread) }.thenByDescending { it.ts },
        )
    }.flowOn(Dispatchers.Default).stateIn(scope, SharingStarted.Eagerly, emptyList())

    /** Every label (custom folder) that any chat carries. */
    val labels: StateFlow<List<String>> = _chats.map { all -> all.values.flatMap { it.labels }.distinct().sorted() }
        .distinctUntilChanged().flowOn(Dispatchers.Default).stateIn(scope, SharingStarted.Eagerly, emptyList())

    fun chat(roomId: String): Flow<ChatState?> = _chats.map { it[roomId] }.distinctUntilChanged()
    fun chatNow(roomId: String): ChatState? = _chats.value[roomId]
    val me get() = _session.value?.userId ?: ""


    val savedServer get() = prefs.getString("baseUrl", "") ?: ""

    fun normalizeServer(input: String): String {
        val t = input.trim().trimEnd('/')
        return if (t.startsWith("http://") || t.startsWith("https://")) t else "https://$t"
    }

    /** A recovery key typed on the sign-in page: used as soon as encryption is ready, so the history opens without another step. */
    @Volatile private var pendingKey = ""

    suspend fun signIn(server: String, username: String, password: String, recoveryKey: String = "") {
        pendingKey = recoveryKey.trim()
        http.baseUrl = normalizeServer(server)
        http.token = null
        val (token, userId, _) = matrix.login(username, password)
        prefs.edit().putString("baseUrl", http.baseUrl).putString("token", token).putString("userId", userId).apply()
        begin(Session(http.baseUrl, token, userId))
    }

    private fun begin(s: Session) {
        http.baseUrl = s.baseUrl
        http.token = s.token
        restoreIdentity()
        // The saved chats are read off the main thread: this runs while the app starts, and a big file on a slow phone held the start up long enough for
        // Android to give up on the background service ("did not start in time"). Syncing waits for it (see syncLoop), so nothing starts from an empty list.
        val ready = CompletableDeferred<Unit>(); cacheReady = ready
        scope.launch(Dispatchers.IO) { try { loadCache(s.userId) } finally { ready.complete(Unit) } }
        _session.value = s
        syncJob?.cancel()
        // Messages wait for encryption to start (a slow phone can take a while). Starting must never be cut short or skipped: the keys other devices send
        // arrive in the same updates, and an update read without encryption running loses them for good.
        syncJob = scope.launch { kotlinx.coroutines.withTimeoutOrNull(90_000) { startE2ee(s) }; syncLoop(s) }
        scope.launch { refreshBridges() }
        scope.launch { runCatching { pager.isAdmin() }.onSuccess { _isAdmin.value = it } }
    }

    // --- Syncing settings by hand --------------------------------------------------------
    /** What you last saved with "Sync settings" for phones and tablets, or null if nothing yet. */
    suspend fun loadSavedSettings(): JsonObject? {
        val me = _session.value?.userId ?: return null
        val c = runCatching { matrix.getAccountData(me, SettingsStore.TYPE) }.getOrNull() ?: return null
        return c.takeIf { (it["v"] as? JsonPrimitive)?.content == "3" && it["settings"] is JsonObject }
    }

    /** Saves the chosen groups of this phone's settings to your account, keeping what was saved for the other groups. */
    suspend fun saveSettingsToAccount(ids: List<String>) {
        val me = _session.value?.userId ?: error("Not signed in")
        val previous = loadSavedSettings()
        matrix.putAccountData(me, SettingsStore.TYPE, settings.mergeSaved(previous, ids, android.os.Build.MODEL))
    }

    // --- Cache -------------------------------------------------------------------

    @OptIn(kotlinx.serialization.ExperimentalSerializationApi::class)
    private fun loadCache(userId: String) {
        runCatching {
            // Bump when the way messages are read changes (e.g. pictures that arrive as edits), so old saved chats are read again.
            if (prefs.getInt("cacheV", 0) != 3) { cacheFile.delete(); prefs.edit().putInt("cacheV", 3).apply(); return }
            if (!cacheFile.exists()) return
            // Read straight from the file: building the whole text first needed several times the file's size in memory.
            val c = cacheFile.inputStream().buffered().use { json.decodeFromStream(cacheSerializer, it) }
            if (c.userId != userId) return
            // Caches from before room types were tracked can't tell DMs from groups: resync from scratch.
            if (c.chats.values.any { it.network != "matrix" && it.roomType == null }) { cacheFile.delete(); return }
            c.chats.values.forEach { ch -> ch.messages.forEach { m -> m.enc?.let(MediaCrypt::register) } } // after a restart, saved pictures still need their keys
            _chats.value = c.chats
            since = c.since; chatsSince = c.since
            _synced.value = true
        }.onFailure { cacheFile.delete() }
    }

    @OptIn(FlowPreview::class, kotlinx.serialization.ExperimentalSerializationApi::class)
    private suspend fun persistLoop() {
        // At most every 20 seconds, and only when something changed. (A plain debounce waits for a quiet moment, which a busy chat never gives: nothing was saved.)
        _chats.sample(20_000).collect {
            cacheReady.await()   // never write the list before the saved one has been read into it
            val me = _session.value?.userId ?: return@collect
            // Chats and the sync position they match, read together. (Reading the position later saved a position that was ahead of the chats,
            // and after a restart the messages in between were never fetched.)
            val (chats, savedSince) = synchronized(cacheLock) { _chats.value to chatsSince }
            withContext(Dispatchers.IO) {
                runCatching {
                    // Keep the file small: recent messages only, nothing still in flight.
                    val trimmed = chats.mapValues { (_, c) ->
                        val sent = c.messages.filter { it.status == STATUS_SENT }
                        if (sent.size <= keepMessages()) c.copy(messages = sent) else sliceNewest(c.copy(messages = sent), keepMessages())
                    }
                    // Written straight to a file (then moved into place), not built as one giant text first.
                    val tmp = File(cacheFile.path + ".tmp")
                    tmp.outputStream().buffered().use { json.encodeToStream(cacheSerializer, Cache(me, savedSince, trimmed), it) }
                    tmp.renameTo(cacheFile)
                }
            }
        }
    }

    // --- End-to-end encryption -----------------------------------------------------

    /** [error] says why encryption could not start, if it could not. */
    data class EncryptionStatus(val ready: Boolean = false, val backupHere: Boolean = false, val backupOnServer: Boolean = false, val deviceId: String = "", val fingerprint: String = "", val error: String? = null, val mismatch: Boolean = false, val missing: Boolean = false, val serverVersion: String? = null, /** Another device made a new recovery key: this phone still saves to the old one and cannot read the new one until its key is entered. */ val keyChanged: Boolean = false, val whyLocked: String = "", /** A master password is set and unlocks the current recovery key. */ val vault: Boolean = false)
    private var startError: String? = null
    private var keyMismatch = false
    private var keyMissing = false
    private val _encryption = MutableStateFlow(EncryptionStatus())
    val encryption: StateFlow<EncryptionStatus> = _encryption.asStateFlow()
    private var e2ee: E2ee? = null
    private var retryJob: Job? = null
    /** Messages we could not read yet (their key has not arrived), by event id. */
    private val waiting = java.util.concurrent.ConcurrentHashMap<String, Pair<String, JsonObject>>()
    private val memberCache = java.util.concurrent.ConcurrentHashMap<String, Pair<Long, List<String>>>()

    private suspend fun startE2ee(s: Session) {
        e2ee?.close(); e2ee = null; waiting.clear(); startError = null
        try {
            val device = prefs.getString("deviceId", null)?.takeIf { it.isNotEmpty() }
                ?: (http.request("GET", "/_matrix/client/v3/account/whoami")["device_id"] as? JsonPrimitive)?.contentOrNull?.also { prefs.edit().putString("deviceId", it).apply() }
                ?: throw java.io.IOException("the server did not say which device this is. Sign out and in again")
            val c = E2ee.create(context, { m, p, b -> http.request(m, p, b) }, s.userId, device)
            c.onKeys = { rooms -> scope.launch { retryWaiting(rooms) } }
            e2ee = c
            kotlinx.coroutines.withTimeoutOrNull(15_000) { c.pump() } // upload this device's keys (it keeps trying in the background if slow)
            if (pendingKey.isNotEmpty()) {
                val key = pendingKey; pendingKey = ""
                runCatching { c.restoreBackup(key) } // a wrong key: the key step opens and asks again
            }
            val ks = c.serverKeyMatches(); keyMismatch = ks == false; keyMissing = ks == null
            scope.launch { retryWaiting() } // messages saved while waiting for a key may have their key now
            retryJob?.cancel()
            retryJob = scope.launch { while (isActive) { delay(45_000); runCatching { c.pump() }; if (keyMissing) { keyMismatch = c.serverKeyMatches() == false; keyMissing = c.serverKeyMatches() == null }; runCatching { refreshEncryptionStatus() }; retryWaiting() } } // and keys can turn up later, from the backup
        } catch (e: Throwable) { startError = e.message ?: e.toString(); android.util.Log.w("Pager", "encryption could not start", e); e2ee?.note("encryption could not start: $startError") }
        refreshEncryptionStatus()
    }

    /** Everything about this phone's encryption as plain text, to read here, copy or save to a file and send. Holds no keys or message text. */
    suspend fun encryptionReport(): String {
        runCatching { refreshEncryptionStatus() }
        val e = _encryption.value; val x = e2ee
        val ver = runCatching { context.packageManager.getPackageInfo(context.packageName, 0).versionName }.getOrNull()
        val sb = StringBuilder()
        sb.appendLine("Pager encryption report (phone)")
        sb.appendLine("App version: $ver    Android ${android.os.Build.VERSION.RELEASE}    ${android.os.Build.MODEL}")
        sb.appendLine("Made: ${java.text.SimpleDateFormat("yyyy-MM-dd HH:mm:ss", java.util.Locale.US).format(java.util.Date())}")
        sb.appendLine("Account: ${_session.value?.userId}")
        sb.appendLine("Device: ${e.deviceId.ifEmpty { "(none)" }}")
        sb.appendLine("Device fingerprint: ${e.fingerprint.chunked(4).joinToString(" ")}")
        sb.appendLine("Encryption: " + if (e.ready) "ready" else "not ready" + (e.error?.let { " ($it)" } ?: ""))
        sb.appendLine("Recovery backup: on this phone = ${e.backupHere}; on the server = ${e.backupOnServer}; server version = ${e.serverVersion ?: "none"}; changed on another device = ${e.keyChanged}")
        sb.appendLine("This phone's key matches the server: " + if (e.mismatch) "NO (mismatch)" else if (e.missing) "unknown (not on the server yet)" else "yes")
        sb.appendLine("Last problem reading updates: ${_syncProblem.value ?: "none"}")
        sb.appendLine("Messages waiting for their key now: ${waiting.size}")
        val locked = x?.lockedLines().orEmpty()
        sb.appendLine("Messages still locked: ${locked.size}" + (x?.whyLocked()?.takeIf { it.isNotEmpty() }?.let { "  ($it)" } ?: ""))
        locked.take(60).forEach { sb.appendLine("  $it") }
        if (locked.size > 60) sb.appendLine("  ... and ${locked.size - 60} more")
        sb.appendLine()
        sb.appendLine("Recent problems (oldest first; kept after restarts):")
        val log = x?.problemLog().orEmpty()
        if (log.isEmpty()) sb.appendLine("  none") else log.forEach { sb.appendLine("  $it") }
        return sb.toString()
    }

    /** Tries again (from the settings screen) after a failed start. */
    suspend fun retryEncryptionStart() { _session.value?.let { startE2ee(it) } }

    suspend fun refreshEncryptionStatus() {
        val e = e2ee ?: run { _encryption.value = EncryptionStatus(error = startError); return }
        val here = e.backupOn(); val server = e.backupVersion(); val mine = e.localBackupVersion(); val vault = if (server != null) KeyVault.backupOf(e.getVault()) else null
        _encryption.value = EncryptionStatus(true, here, server != null, e.deviceId, e.fingerprint(), mismatch = keyMismatch, missing = keyMissing,
            serverVersion = server?.first, keyChanged = server != null && here && mine != null && mine != server.first, whyLocked = e.whyLocked(), vault = vault != null && vault == server?.first)
    }

    /** Deletes the old recovery backup and starts a new one: every other device is then asked for the new key. Returns the new key to show once. */
    suspend fun resetRecoveryKey(): String {
        val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet")
        return e.resetBackup().also { runCatching { e.putVault(JsonObject(emptyMap())) }; refreshEncryptionStatus(); resyncFromServer() }   // read everything again under the new key
    }

    /** Starts the recovery backup and returns the recovery key to show once. */
    suspend fun createRecoveryKey(): String {
        val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet")
        return e.createBackup().also { runCatching { e.putVault(JsonObject(emptyMap())) }; refreshEncryptionStatus() } // a master password opened the old key
    }

    /** Reads the backup with a recovery key; returns how many message keys were restored. */
    suspend fun restoreWithRecoveryKey(key: String): Int {
        val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet")
        val found = KeyVault.find(key) { runCatching { org.matrix.rustcomponents.sdk.crypto.BackupRecoveryKey.fromBase58(it.filterNot { c -> c.isWhitespace() }) }.isSuccess }
            ?: throw java.io.IOException("That isn't a recovery key. It starts with letters and numbers in groups of four, like EsTc 4xYz …")
        return e.restoreBackup(found).also {
            refreshEncryptionStatus()
            // With the key changed, read everything from the server again so no message is left behind from before the keys matched.
            resyncFromServer(); scope.launch { delay(5_000); retryWaiting() }
        }
    }

    /**
     * Turns on end-to-end encryption for a page. From then on its messages are encrypted. Older messages stay as they were on the server,
     * and encryption can't be turned off again. Refuses when the page's app (bridge) can't read encrypted messages, which would break the page.
     */
    suspend fun enableEncryption(roomId: String) {
        val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet. Try again in a moment.")
        if (_chats.value[roomId]?.encrypted == true) return
        val bots = matrix.joinedMembers(roomId).keys.filter { Regex("^@[a-z]*bot:").containsMatchIn(it) }
        if (!e.botsCanEncrypt(bots)) throw java.io.IOException("This page's app isn't set up for encryption on your server yet (the server admin turns it on)")
        try {
            matrix.setState(roomId, "m.room.encryption", buildJsonObject { put("algorithm", "m.megolm.v1.aes-sha2"); put("rotation_period_ms", 604_800_000L); put("rotation_period_msgs", 100) })
        } catch (x: ApiException) {
            if (x.status != 403) throw java.io.IOException(x.message ?: "Couldn't turn on encryption")
            // Pages from connected apps belong to the app's bot, so you can't change them yourself: the server does it for you.
            try { matrix.encryptRoom(roomId) }
            catch (y: ApiException) { throw java.io.IOException(if (y.status == 409) "The server isn't set up to turn encryption on for you (the admin turns on server control)" else (y.message ?: "Couldn't turn on encryption")) }
        }
        update(roomId) { it.copy(encrypted = true) }
    }

    /** Turns encryption on for every page that can take it. Returns how many were turned on and the pages that could not (name to reason). */
    suspend fun enableEncryptionForAll(onProgress: (Int, Int) -> Unit = { _, _ -> }): Pair<Int, List<Pair<String, String>>> {
        val me = _session.value?.userId ?: return 0 to emptyList()
        val todo = _chats.value.values.filter { !it.encrypted && !it.isBotRoom(me) && !it.isStories }
        var done = 0; val failed = mutableListOf<Pair<String, String>>()
        todo.forEachIndexed { i, c ->
            try { enableEncryption(c.id); done++ } catch (x: Exception) { failed.add(SyncReducer.displayName(c, me) to (x.message ?: "Failed")) }
            onProgress(i + 1, todo.size)
        }
        return done to failed
    }

    /** Locks this phone's recovery key with a master password and keeps the locked copy in the account. */
    suspend fun setMasterPassword(password: String) {
        val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet")
        val key = e.currentRecoveryKey(); val server = e.backupVersion(); val mine = e.localBackupVersion()
        if (key == null || server == null || mine != server.first) throw java.io.IOException("This phone doesn't hold your current recovery key. Enter the recovery key here first, or use a device that does")
        e.putVault(KeyVault.seal(key, password, server.first))
        refreshEncryptionStatus()
    }

    /** Takes the master password off the account. The recovery key itself is unchanged. */
    suspend fun removeMasterPassword() {
        val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet")
        e.putVault(JsonObject(emptyMap())); refreshEncryptionStatus()
    }

    /** The recovery key to show, copy or save. With a master password set, the right password is needed. */
    suspend fun showRecoveryKey(password: String): String {
        val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet")
        val vault = if (_encryption.value.vault) e.getVault(fresh = true) else null
        if (vault != null && KeyVault.backupOf(vault) != null) { if (password.isEmpty()) throw java.io.IOException("Enter your master password"); return KeyVault.open(vault, password) }
        return e.currentRecoveryKey() ?: throw java.io.IOException("This phone doesn't hold the recovery key")
    }

    /** A new device: opens the recovery key with the master password and restores the history with it. Returns how many message keys came back. */
    suspend fun restoreWithMasterPassword(password: String): Int {
        val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet")
        val vault = e.getVault(fresh = true)?.takeIf { KeyVault.backupOf(it) != null } ?: throw java.io.IOException("No master password is set on this account")
        return restoreWithRecoveryKey(KeyVault.open(vault, password))
    }

    /** Every message key on this device, scrambled with a passphrase, as text for a file. */
    suspend fun exportKeyFile(passphrase: String): String = (e2ee ?: throw java.io.IOException("Encryption is not ready yet")).exportKeys(passphrase)

    /** Reads a key file; returns how many keys were new here. */
    suspend fun importKeyFile(text: String, passphrase: String): Int = (e2ee ?: throw java.io.IOException("Encryption is not ready yet")).importKeys(text, passphrase).also { retryWaiting() }

    private fun unreadable(e: JsonObject) = JsonObject(e + mapOf(
        "type" to JsonPrimitive("m.room.message"),
        "content" to buildJsonObject { put("msgtype", "m.text"); put("body", SyncReducer.WAITING_TEXT); put("pagerWaiting", true); put("pagerRaw", e) },
    ))

    /** Replaces m.room.encrypted events with what they say. Unreadable ones become a placeholder and are tried again when keys arrive. */
    private suspend fun decryptEvents(roomId: String, events: List<JsonObject>): List<JsonObject> {
        if (events.none { (it["type"] as? JsonPrimitive)?.contentOrNull == "m.room.encrypted" }) return events
        val e = e2ee
        return events.map { ev ->
            if ((ev["type"] as? JsonPrimitive)?.contentOrNull != "m.room.encrypted") ev
            // Encryption may not have finished starting yet (a slow phone, right after signing in). The message must NOT be passed on as it is:
            // the app would drop it, and the sync has already moved past it. Keep it as a locked placeholder; it opens once encryption is ready.
            else (e?.decrypt(roomId, ev)) ?: unreadable(ev).also { if (e != null) retrySoon(roomId) }
        }
    }

    /** How many times in a row an update with keys in it could not be handed to the encryption library; after a few tries we move on rather than stall. */
    private var keyHandoverFailures = 0
    private fun hasToDevice(res: JsonObject) = ((res["to_device"] as? JsonObject)?.get("events") as? JsonArray)?.isNotEmpty() == true

    private suspend fun decryptSync(res: JsonObject): JsonObject {
        var e = e2ee
        // Keys come in the update's "to_device" part and the server will not send them again once we move on. So if encryption is not
        // running yet, or hands them back with an error, we must not move on: try again with the same update (a few times, then give up).
        if (e == null && hasToDevice(res)) {
            kotlinx.coroutines.withTimeoutOrNull(20_000) { while (e2ee == null && scope.isActive) delay(300) }
            e = e2ee
            if (e == null && keyHandoverFailures++ < 6) throw java.io.IOException("encryption is not ready: holding this update so its keys are not lost")
        }
        if (e != null) try {
            try { e.receiveSync(res) } catch (x: CancellationException) { throw x } catch (_: Throwable) { delay(500); e.receiveSync(res) }
            keyHandoverFailures = 0
        } catch (x: CancellationException) { throw x } catch (x: Throwable) {
            if (hasToDevice(res) && keyHandoverFailures++ < 6) { delay(1_500); throw x }      // same update again: its keys must not be dropped
        }
        val rooms = res["rooms"] as? JsonObject ?: return res
        val join = rooms["join"] as? JsonObject ?: return res
        val newJoin = JsonObject(join.mapValues { (roomId, room) ->
            val r = room as? JsonObject ?: return@mapValues room
            val tl = r["timeline"] as? JsonObject ?: return@mapValues room
            val events = (tl["events"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: return@mapValues room
            JsonObject(r + ("timeline" to JsonObject(tl + ("events" to JsonArray(decryptEvents(roomId, events))))))
        })
        return JsonObject(res + ("rooms" to JsonObject(rooms + ("join" to newJoin))))
    }

    /** Opens messages that were waiting for a key, in the pages whose keys just arrived (or everywhere with no list). They are kept on the message itself, so this also works after a restart. */
    private val askedBackup = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val retrying = java.util.concurrent.ConcurrentHashMap<String, Long>()
    /** A message that cannot be read yet: look again after 1, 2, 4, 8, 15 and 30 seconds (the key is usually only moments behind), not once after 4 seconds and then a minute later. */
    private fun retrySoon(roomId: String) {
        val now = System.currentTimeMillis()
        if (now - (retrying[roomId] ?: 0L) < 900L) return
        retrying[roomId] = now
        scope.launch { var last = 0L; for (ms in listOf(1_000L, 2_000L, 4_000L, 8_000L, 15_000L, 30_000L)) { delay(ms - last); last = ms; retryWaiting(listOf(roomId)) } }
    }
    private suspend fun retryWaiting(rooms: List<String>? = null) {
        val e = e2ee ?: return
        for ((roomId, chat) in _chats.value.entries.toList()) {
            if (rooms != null && roomId !in rooms) continue
            for (m in chat.messages.filter { it.sealed != null }) {
                val raw = runCatching { kotlinx.serialization.json.Json.parseToJsonElement(m.sealed!!) as? JsonObject }.getOrNull() ?: continue
                // The recovery backup may hold this message's key (another device of yours saved it there): ask, at most once a minute per key.
                val sid = ((raw["content"] as? JsonObject)?.get("session_id") as? JsonPrimitive)?.contentOrNull
                if (sid != null && System.currentTimeMillis() - (askedBackup[roomId + sid] ?: 0L) > 6_000L) { askedBackup[roomId + sid] = System.currentTimeMillis(); e.fetchKeyFromBackup(roomId, sid) }
                val clear = e.decrypt(roomId, raw) ?: continue
                update(roomId) { SyncReducer.replaceDecrypted(it, clear) }
                releaseAlert(m.id, SyncReducer.toMsg(clear)?.let { previewOf(it) })
            }
            update(roomId) { SyncReducer.relabelUnreadable(it, System.currentTimeMillis()) }
        }
    }

    private var warmLocks: java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.sync.Mutex>? = null
    private val warmedAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    /** Called when a page is opened: does the slow part of sending (devices, secure channels, room key) now, so the first message goes out at once. */
    fun warmUp(roomId: String) {
        if (_chats.value[roomId]?.encrypted != true) return
        if (System.currentTimeMillis() - (warmedAt[roomId] ?: 0L) < 2 * 60_000L) return
        warmedAt[roomId] = System.currentTimeMillis()
        scope.launch {
            val e = e2ee ?: return@launch
            runCatching { warmLocks?.getOrPut(roomId) { kotlinx.coroutines.sync.Mutex() }?.withLock { e.prepare(roomId, roomMembers(roomId)) } }
        }
    }

    private suspend fun roomMembers(roomId: String): List<String> {
        memberCache[roomId]?.takeIf { System.currentTimeMillis() - it.first < 5 * 60_000L }?.let { return it.second }
        val ids = matrix.joinedMembers(roomId).keys.toList()
        memberCache[roomId] = System.currentTimeMillis() to ids
        return ids
    }

    init {
        scope.launch { while (isActive) { delay(30_000); runCatching { trimPulledHistory() } } }
        watchImport()
        autoSave.start(_chats, { settings.value }, { _session.value?.userId }, { it.name }) { AppLog.crumb("auto-download", it) }
        // Messages to one page are encrypted one after another. The first message in a page is slow (it has to share keys), and a quick
        // second one used to overtake it, so they arrived in the wrong order.
        val sendLocks = java.util.concurrent.ConcurrentHashMap<String, kotlinx.coroutines.sync.Mutex>()
        warmLocks = sendLocks
        matrix.sendHook = { roomId, type, content ->
            if (_chats.value[roomId]?.encrypted != true) type to content
            else sendLocks.getOrPut(roomId) { kotlinx.coroutines.sync.Mutex() }.withLock {
                val e = e2ee ?: throw java.io.IOException("Encryption is not ready yet. Try again in a moment.")
                val encrypted = e.encrypt(roomId, type, content, roomMembers(roomId))
                // Relations (edits, replies, reactions) stay visible outside the encryption so the server can group them.
                "m.room.encrypted" to (content["m.relates_to"]?.let { JsonObject(encrypted + ("m.relates_to" to it)) } ?: encrypted)
            }
        }
    }

    /** Uploads a file for a page: scrambled first when the page is encrypted. Returns the address and, if scrambled, the key material. */
    private suspend fun uploadFor(roomId: String, name: String, mime: String, size: Long, open: () -> java.io.InputStream): Pair<String, EncFile?> {
        if (_chats.value[roomId]?.encrypted != true) return http.upload(name, mime, size, open) to null
        // Scramble to a temporary file, so even a 30 MB file never sits in memory more than a little at a time.
        val tmp = File(context.cacheDir, "enc-upload-${System.nanoTime()}")
        try {
            val ef = withContext(Dispatchers.IO) { open().use { MediaCrypt.encryptToFile(it, tmp) } }
            val mxc = http.upload("encrypted", "application/octet-stream", tmp.length()) { tmp.inputStream() }
            return mxc to ef.copy(url = mxc)
        } finally { tmp.delete() }
    }

    private fun JsonObjectBuilder.putMedia(mxc: String, enc: EncFile?) {
        if (enc == null) { put("url", mxc); return }
        putJsonObject("file") {
            put("url", mxc)
            putJsonObject("key") { put("kty", "oct"); put("key_ops", JsonArray(listOf(JsonPrimitive("encrypt"), JsonPrimitive("decrypt")))); put("alg", "A256CTR"); put("k", enc.k); put("ext", true) }
            put("iv", enc.iv); putJsonObject("hashes") { put("sha256", enc.sha256) }; put("v", "v2")
        }
    }

    // --- Sync --------------------------------------------------------------------

    /** The last thing that went wrong while reading an update from the server, for the Encryption settings (cleared by the next good update). */
    private val _syncProblem = MutableStateFlow<String?>(null)
    val syncProblem: StateFlow<String?> = _syncProblem.asStateFlow()
    private fun noteSyncProblem(what: String, e: Throwable) {
        android.util.Log.w("Pager", "problem $what", e)
        _syncProblem.value = "$what: ${e::class.java.simpleName}: ${e.message ?: ""}".take(300)
        e2ee?.note(_syncProblem.value.orEmpty())
        AppLog.incident(what, "${e::class.java.simpleName}: ${e.message ?: ""}", e.stackTraceToString())
    }

    /**
     * A brand-new phone gets no chats until its keys are entered: while the key step is open it receives only what it needs to finish it
     * (keys and account data), then everything. Phones that already have their keys, or saved chats, start as usual.
     */
    /** Paused while a new account's phone could not read its messages: switch on once the cause is found. */
    private val holdNewDevices = false
    private suspend fun holdUntilKeys() {
        val e = e2ee ?: return
        if (!holdNewDevices || since != null) return
        val keyPrefs = context.getSharedPreferences("pager.keysetup", Context.MODE_PRIVATE)
        var token: String? = null
        while (scope.isActive && !keyPrefs.getBoolean("done." + e.deviceId, false) && !e.backupOn()) {
            try {
                val res = matrix.syncKeysOnly(token); token = (res["next_batch"] as? JsonPrimitive)?.content
                // The keys in this update must not be dropped: it will not be sent again.
                try { e.receiveSync(res) } catch (c: CancellationException) { throw c } catch (_: Throwable) { delay(500); e.receiveSync(res) }
            } catch (c: CancellationException) { throw c } catch (_: Throwable) { delay(2000) }
            delay(800)
        }
    }

    private var syncFailing = false
    /** When the phone first lost the server in this stretch, and whether that has been filed as a problem yet (only an outage of 15 minutes or more is one). */
    private val OFFLINE_PROBLEM_MS = 15 * 60_000L
    private var offlineSince = 0L
    private var offlineFiled = false
    /** Completes when the saved chats have been read (or there were none). */
    @Volatile private var cacheReady = CompletableDeferred<Unit>().also { it.complete(Unit) }

    private suspend fun syncLoop(s: Session) {
        cacheReady.await()
        runCatching { holdUntilKeys() }
        var backoff = 1000L
        while (scope.isActive) {
            try {
                val raw = matrix.sync(since)
                // If reading the encrypted parts goes wrong, show the update with those messages still locked rather than never moving on.
                val res = try { decryptSync(raw) } catch (e: CancellationException) { throw e } catch (e: Throwable) { noteSyncProblem("decrypting", e); if (hasToDevice(raw) && keyHandoverFailures in 1..6) continue; raw }
                val initial = since == null
                val r = try { SyncReducer.apply(_chats.value, res, s.userId, initial) } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                    noteSyncProblem("reading messages", e)
                    if (res === raw) throw e
                    SyncReducer.apply(_chats.value, raw, s.userId, initial)
                }
                // The update is in: move on to the next one now, whatever the notifications and bookkeeping below do. One failure there must never
                // make this phone read the same update again forever (that left it out of step with your other devices).
                // The chats and the position they are up to change together, so the saved copy can never have one without the other.
                val next = (res["next_batch"] as? JsonPrimitive)?.content ?: since
                val before = _chats.value
                synchronized(cacheLock) { _chats.value = r.chats; since = next; chatsSince = next }
                // A page that was unread and now is not was read on another device (or app): take its alert down here too.
                runCatching {
                    Notifier.clearRead(context, r.chats.values.filter { c -> before[c.id]?.let { it.unread > 0 || it.reactionUnread > 0 || it.markedUnread } == true && c.unread == 0 && c.reactionUnread == 0 && !c.markedUnread }.map { it.id })
                }
                lastSyncOk = System.currentTimeMillis()
                for (c in r.chats.values) if (c.gap != null) fillGap(c.id)   // (also picks up a hole saved by an earlier session)
                try {
                    r.muted?.let { _muted.value = it }
                    // Pages whose newest events were all bookkeeping arrive with no messages: fetch a few older messages for the first of them now,
                    // so the list shows something to read instead of "No messages yet" until each one is opened.
                    if (initial) {
                        val empty = r.chats.values.filter { it.messages.isEmpty() && !it.reachedStart }.take(25).map { it.id }
                        if (empty.isNotEmpty()) scope.launch { for (id in empty) { loadOlder(id); delay(150) } }
                    }
                    for ((type, c) in r.accountData) if (type.startsWith("app.pager.contacts.")) {
                        val rows = ((c["rows"] as? JsonArray) ?: JsonArray(emptyList())).mapNotNull { row ->
                            val a = row as? JsonArray
                            val n = (a?.getOrNull(0) as? JsonPrimitive)?.takeIf { p -> p.isString }?.content; val nm = (a?.getOrNull(1) as? JsonPrimitive)?.takeIf { p -> p.isString }?.content
                            if (n != null && nm != null) n to nm else null
                        }
                        Names.add(rows, override = true, mine = true)
                        (c["chunks"] as? JsonPrimitive)?.content?.toIntOrNull()?.let { contactChunks = maxOf(contactChunks, it) }
                    }
                    r.accountData["app.pager.links"]?.let { c ->
                        val ser = kotlinx.serialization.serializer<List<List<String>>>()
                        runCatching { json.decodeFromJsonElement(ser, c["groups"] ?: JsonArray(emptyList())) }.onSuccess { _links.value = it; writeJson("links", ser, it) }
                    }
                    r.accountData["app.pager.favorite_gifs"]?.let { c ->
                        runCatching { json.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(Gif.serializer()), c["gifs"] ?: JsonArray(emptyList())) }
                            .onSuccess { _favoriteGifs.value = it; writeJson("favoriteGifs", kotlinx.serialization.builtins.ListSerializer(Gif.serializer()), it) }
                    }
                    r.userStickers?.let { _userStickers.value = it; writeJson("userStickers", StickerPack.serializer().nullable, it) }
                    r.invites.forEach { id -> scope.launch { runCatching { matrix.join(id) } } }
                    val muted = _muted.value
                    val st = settings.value
                    // Beeper-style: muted and low-priority chats stay quiet except for @mentions and replies to you.
                    val cal = java.util.Calendar.getInstance()
                    val nowMin = cal.get(java.util.Calendar.HOUR_OF_DAY) * 60 + cal.get(java.util.Calendar.MINUTE)
                    val day = cal.get(java.util.Calendar.DAY_OF_WEEK) - 1
                    for (m in r.incoming) {
                        val c = r.chats[m.roomId]
                        if (!initial) Driving.maybeReply(this, context, st, m, muted, c?.lowPriority == true)
                        // A nudge, ring or picture meant to get your attention (only fresh ones, and never from a muted page).
                        if (m.attention != null && m.msgId != null && !initial && m.roomId !in muted && Attention.fresh(m.ts)) {
                            val a = Attention.Alert(m.msgId, m.roomId, m.chat, m.sender, m.attention, if (m.attention == "image") m.mxc else null)
                            Attention.raise(context, a, appInForeground)
                            if (!appInForeground) Notifier.attention(context, store = this, a)
                            continue
                        }
                        // A message that cannot be read yet makes no alert (and never one that says it is locked): it waits for its key and then alerts with its own words.
                        if (m.locked && m.msgId != null) { holdAlert(m); continue }
                        alertFor(m)
                    }
                    if (settings.value.unarchiveOnMessage) {
                        r.incoming.map { it.roomId }.distinct().filter { it !in muted && r.chats[it]?.archived == true }.forEach { setTag(it, "u.archived", false) }
                    }
                    expireMutes()
                } catch (e: CancellationException) { throw e } catch (e: Throwable) { noteSyncProblem("handling an update", e) }
                _synced.value = true
                backoff = 1000L
                if (syncFailing) { AppLog.crumb("sync", "working again"); syncFailing = false }
                offlineSince = 0L; offlineFiled = false
                if (res === raw) _syncProblem.value = null
            } catch (e: ApiException) {
                // The server no longer knows this sign-in. The phone signs out, but keeps its encryption keys: they are the only copy of the keys for messages that were never backed up.
                if (e.status == 401) { signOutLocal(wipeKeys = false); return }
                if (!syncFailing) { syncFailing = true; AppLog.crumb("sync", "failed (server answered ${e.status}), trying again"); if (e.status >= 500) AppLog.incident("sync", "server answered ${e.status}") }
                if (e.status == 400 && since != null) { synchronized(cacheLock) { since = null; chatsSince = null; _chats.value = emptyMap() }; continue } // stale cache token
                delay(backoff); backoff = (backoff * 2).coerceAtMost(30_000)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                if (NetErrors.isNoConnection(e)) {
                    // Losing the server for a minute (the home router restarts every morning, Wi-Fi changes, the signal drops) is not a problem: the activity trail says so, and only
                    // an outage that goes on for 15 minutes is filed as one.
                    val now = System.currentTimeMillis()
                    if (!syncFailing) { syncFailing = true; offlineSince = now; AppLog.crumb("sync", "no connection (${e::class.java.simpleName}), trying again") }
                    else if (!offlineFiled && offlineSince > 0 && now - offlineSince >= OFFLINE_PROBLEM_MS) { offlineFiled = true; AppLog.incident("sync", "no connection for 15 minutes: ${e::class.java.simpleName}") }
                } else {
                    if (!syncFailing) { syncFailing = true; AppLog.crumb("sync", "failed (${e::class.java.simpleName}), trying again") }
                    noteSyncProblem("updating", e)
                }
                delay(backoff); backoff = (backoff * 2).coerceAtMost(30_000)
            }
        }
    }

    // --- Messaging ---------------------------------------------------------------

    private fun update(roomId: String, f: (ChatState) -> ChatState) {
        _chats.update { m -> m[roomId]?.let { m + (roomId to f(it)) } ?: m }
    }

    private fun addLocal(roomId: String, m: Msg) {
        val s = settings.value
        if (s.convoSounds && appInForeground && roomId == openRoom) ChatSounds.play(s.sendSound, s.convoSoundVolume)
        update(roomId) { it.copy(messages = it.messages + m) }
    }
    private fun setStatus(roomId: String, id: String, status: Int, newId: String? = null) = update(roomId) { c ->
        // If sync already delivered the real event it replaced the local echo, and this finds nothing.
        c.copy(messages = c.messages.map { if (it.id == id) it.copy(status = status, id = newId ?: it.id) else it })
    }

    private fun textContent(text: String, replyTo: String?, mentions: List<String>, html: String? = null) = buildJsonObject {
        put("msgtype", "m.text"); put("body", text)
        if (html != null) { put("format", "org.matrix.html"); put("formatted_body", html) }
        if (replyTo != null) putJsonObject("m.relates_to") { putJsonObject("m.in_reply_to") { put("event_id", replyTo) } }
        if (mentions.isNotEmpty()) putJsonObject("m.mentions") { put("user_ids", JsonArray(mentions.map { JsonPrimitive(it) })) }
    }

    fun send(roomId: String, text: String, replyTo: String? = null, mentions: List<String> = emptyList()) {
        val me = _session.value?.userId ?: return
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        val html = if (settings.value.markdown) Format.markdownToHtml(text) else null
        addLocal(roomId, Msg(localId, me, System.currentTimeMillis(), "m.text", text, replyTo = replyTo, txn = txn, status = STATUS_SENDING, mentions = mentions, html = html))
        setDraft(roomId, "")
        scope.launch {
            runCatching { matrix.send(roomId, "m.room.message", txn, textContent(text, replyTo, mentions, html)) }
                .onSuccess { setStatus(roomId, localId, STATUS_SENT, it) }
                .onFailure { setStatus(roomId, localId, STATUS_FAILED) }
        }
    }

    /** A nudge, ring or picture: an ordinary message to other apps, an alert on Pager. */
    fun sendAttention(roomId: String, kind: String) {
        val me = _session.value?.userId ?: return
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        val text = Attention.text(kind)
        addLocal(roomId, Msg(localId, me, System.currentTimeMillis(), "m.text", text, txn = txn, status = STATUS_SENDING, attention = kind))
        scope.launch {
            runCatching { matrix.send(roomId, "m.room.message", txn, buildJsonObject { put("msgtype", "m.text"); put("body", text); putJsonObject(Attention.FIELD) { put("kind", kind) } }) }
                .onSuccess { setStatus(roomId, localId, STATUS_SENT, it) }
                .onFailure { setStatus(roomId, localId, STATUS_FAILED) }
        }
    }

    fun retry(roomId0: String, msg: Msg) {
        val roomId = roomFor(roomId0, msg.id)
        update(roomId) { c -> c.copy(messages = c.messages.filter { it.id != msg.id }) }
        send(roomId, msg.body, msg.replyTo, msg.mentions)
    }


    fun edit(roomId0: String, eventId: String, newText: String) {
        val roomId = roomFor(roomId0, eventId)
        update(roomId) { c -> c.copy(messages = c.messages.map { if (it.id == eventId) it.copy(body = newText, edited = true) else it }) }
        scope.launch {
            runCatching {
                matrix.send(roomId, "m.room.message", UUID.randomUUID().toString(), buildJsonObject {
                    put("msgtype", "m.text"); put("body", "* $newText")
                    putJsonObject("m.new_content") { put("msgtype", "m.text"); put("body", newText) }
                    putJsonObject("m.relates_to") { put("rel_type", "m.replace"); put("event_id", eventId) }
                })
            }
        }
    }

    fun delete(roomId0: String, eventId: String) {
        val roomId = roomFor(roomId0, eventId)
        update(roomId) { c -> c.copy(messages = c.messages.filter { it.id != eventId }) }
        _stars.update { l -> l.filterNot { it.eventId == eventId } }.also { writeJson("stars", ListSerializer(Star.serializer()), _stars.value) }
        scope.launch { runCatching { matrix.redact(roomId, eventId, UUID.randomUUID().toString()) } }
    }

    /** Adds your reaction, or removes it if you already used that emoji. */
    fun react(roomId0: String, eventId: String, key: String) {
        val roomId = roomFor(roomId0, eventId)
        val me = _session.value?.userId ?: return
        val chat = _chats.value[roomId] ?: return
        rememberEmoji(key)
        val existing = chat.reactionRefs.entries.firstOrNull { it.value.target == eventId && it.value.key == key && it.value.sender == me }
        if (existing != null) {
            scope.launch { runCatching { matrix.redact(roomId, existing.key, UUID.randomUUID().toString()) } }
            update(roomId) { c ->
                c.copy(
                    reactionRefs = c.reactionRefs - existing.key,
                    reactions = c.reactions.mapValues { (t, byKey) -> if (t == eventId) byKey.mapValues { (k, v) -> if (k == key) v - me else v }.filterValues { it.isNotEmpty() } else byKey },
                )
            }
        } else {
            val localRef = "local-react-${UUID.randomUUID()}"
            update(roomId) { c ->
                val byKey = c.reactions[eventId].orEmpty()
                c.copy(reactions = c.reactions + (eventId to (byKey + (key to (byKey[key].orEmpty() + me)))), reactionRefs = c.reactionRefs + (localRef to ReactionRef(eventId, key, me)))
            }
            scope.launch {
                runCatching {
                    val id = matrix.send(roomId, "m.reaction", UUID.randomUUID().toString(), buildJsonObject {
                        putJsonObject("m.relates_to") { put("rel_type", "m.annotation"); put("event_id", eventId); put("key", key) }
                    })
                    update(roomId) { c -> c.copy(reactionRefs = c.reactionRefs - localRef + (id to ReactionRef(eventId, key, me))) }
                }
            }
        }
    }

    private fun rememberEmoji(e: String) = settings.update { copy(recentEmoji = (listOf(e) + recentEmoji.filter { it != e }).take(24)) }

    fun forward(msg: Msg, toRoom: String) {
        if (msg.enc != null && msg.mxc != null) { // an encrypted attachment: read it, and send it again as the destination page wants it (encrypted or not)
            scope.launch {
                val file = media.fetch(msg.mxc) ?: return@launch
                sendBytes(toRoom, withContext(Dispatchers.IO) { file.readBytes() }, msg.body, msg.mime ?: "application/octet-stream", msg.type, msg.w, msg.h)
            }
            return
        }
        val me = _session.value?.userId ?: return
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        addLocal(toRoom, msg.copy(id = localId, sender = me, ts = System.currentTimeMillis(), txn = txn, status = STATUS_SENDING, replyTo = null, edited = false))
        scope.launch {
            runCatching {
                matrix.send(toRoom, "m.room.message", txn, buildJsonObject {
                    put("msgtype", msg.type); put("body", msg.body)
                    msg.mxc?.let { put("url", it) }
                    msg.geo?.let { put("geo_uri", it) }
                    if (msg.mime != null || msg.size != null || msg.w != null) putJsonObject("info") {
                        msg.mime?.let { put("mimetype", it) }; msg.size?.let { put("size", it) }; msg.w?.let { put("w", it) }; msg.h?.let { put("h", it) }
                    }
                })
            }.onSuccess { setStatus(toRoom, localId, STATUS_SENT, it) }.onFailure { setStatus(toRoom, localId, STATUS_FAILED) }
        }
    }

    // --- Typing, read state ------------------------------------------------------

    fun typing(roomId: String, on: Boolean) {
        if (!settings.value.sendTyping) return
        val now = System.currentTimeMillis()
        if (on && now - lastTyping < 4000) return
        lastTyping = if (on) now else 0L
        val me = _session.value?.userId ?: return
        scope.launch { runCatching { matrix.typing(me, roomId, on) } }
    }

    /** Marks a chat read; chats shown merged with it are marked read together. */
    fun markRead(roomId: String) {
        val ids = if (roomId in _solo.value) listOf(roomId) else Links.groupOf(_links.value, roomId) ?: listOf(roomId)
        ids.forEach { markReadOne(it) }
    }
    private fun markReadOne(roomId: String) {
        // Whatever the counter says, an alert for this page that is still on the screen has been dealt with.
        Notifier.clear(context, roomId)
        val c = _chats.value[roomId] ?: return
        val last = c.messages.lastOrNull { it.status == STATUS_SENT } ?: return
        val me = _session.value?.userId ?: return
        if (c.unread == 0 && c.reactionUnread == 0 && !c.markedUnread) return
        update(roomId) { it.copy(unread = 0, reactionUnread = 0, markedUnread = false) }
        val private = !settings.value.sendReadReceipts
        scope.launch {
            runCatching { matrix.markRead(roomId, last.id, private) }
            if (c.markedUnread) runCatching { matrix.setMarkedUnread(me, roomId, false) }
        }
    }

    fun markUnread(roomId: String, unread: Boolean) {
        val me = _session.value?.userId ?: return
        update(roomId) { it.copy(markedUnread = unread) }
        scope.launch { runCatching { matrix.setMarkedUnread(me, roomId, unread) } }
    }

    fun markAllRead() { _chats.value.values.filter { it.unread > 0 || it.reactionUnread > 0 || it.markedUnread }.forEach { markRead(it.id) } }

    // --- Media -------------------------------------------------------------------

    fun describe(uri: Uri): Picked {
        val cr = context.contentResolver
        var name = "file"; var size = 0L
        cr.query(uri, null, null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                c.getColumnIndex(OpenableColumns.DISPLAY_NAME).takeIf { it >= 0 }?.let { name = c.getString(it) ?: name }
                c.getColumnIndex(OpenableColumns.SIZE).takeIf { it >= 0 }?.let { size = c.getLong(it) }
            }
        }
        val mime = cr.getType(uri) ?: "application/octet-stream"
        var w: Int? = null; var h: Int? = null
        if (mime.startsWith("image/")) runCatching {
            val o = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            cr.openInputStream(uri)?.use { android.graphics.BitmapFactory.decodeStream(it, null, o) }
            w = o.outWidth.takeIf { it > 0 }; h = o.outHeight.takeIf { it > 0 }
        }
        return Picked(uri, name, mime, size, w, h)
    }

    /** [viewOnce]: Signal shows the picture or video once and then it is gone (the bridge turns this into Signal's own view-once). */
    fun sendFile(roomId: String, uri: Uri, viewOnce: Boolean = false, caption: String? = null, attention: String? = null, replyTo: String? = null) {
        val me = _session.value?.userId ?: return
        val p = describe(uri)
        // "High" quality shrinks big photos (2048px, JPEG) before upload; GIFs, WebP and other files are never touched.
        if (settings.value.imageQuality == "high" && (p.mime == "image/jpeg" || p.mime == "image/png")) {
            scope.launch {
                val shrunk = runCatching { shrink(uri) }.getOrNull()
                if (shrunk != null) sendBytes(roomId, shrunk.first, p.name.substringBeforeLast('.') + ".jpg", "image/jpeg", "m.image", shrunk.second, shrunk.third, viewOnce, caption, attention, replyTo)
                else sendOriginal(roomId, uri, p, viewOnce, caption, attention, replyTo)
            }
            return
        }
        sendOriginal(roomId, uri, p, viewOnce, caption, attention, replyTo)
    }

    private fun shrink(uri: Uri): Triple<ByteArray, Int, Int> {
        val opts = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)!!.use { android.graphics.BitmapFactory.decodeStream(it, null, opts) }
        var sample = 1
        while (opts.outWidth / (sample * 2) >= 2048 || opts.outHeight / (sample * 2) >= 2048) sample *= 2
        val bmp = context.contentResolver.openInputStream(uri)!!.use { android.graphics.BitmapFactory.decodeStream(it, null, android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }) }!!
        val out = java.io.ByteArrayOutputStream()
        bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, out)
        return Triple(out.toByteArray(), bmp.width, bmp.height)
    }

    private fun sendOriginal(roomId: String, uri: Uri, p: Picked, viewOnce: Boolean = false, caption: String? = null, attention: String? = null, replyTo: String? = null) {
        val me = _session.value?.userId ?: return
        // Sent as a kind the other network accepts (a bridge turns back, say, a .m4a labelled audio/x-m4a, and the message then sits on "Sent").
        val (type, sendMime) = MediaKind.of(p.mime, (_chats.value[roomId]?.network ?: "matrix") != "matrix")
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        addLocal(roomId, Msg(localId, me, System.currentTimeMillis(), type, p.name, mxc = null, mime = sendMime, size = p.size, w = p.w, h = p.h, txn = txn, status = STATUS_SENDING, caption = caption?.trim()?.ifEmpty { null }, replyTo = replyTo))
        scope.launch {
            runCatching {
                val (mxc, enc) = uploadFor(roomId, p.name, p.mime, p.size) { context.contentResolver.openInputStream(uri)!! }
                matrix.send(roomId, "m.room.message", txn, buildJsonObject {
                    put("msgtype", type); put("body", caption?.trim()?.ifEmpty { null } ?: p.name); if (!caption.isNullOrBlank()) put("filename", p.name); putMedia(mxc, enc)
                    if (replyTo != null) putJsonObject("m.relates_to") { putJsonObject("m.in_reply_to") { put("event_id", replyTo) } }
                    if (viewOnce && (type == "m.image" || type == "m.video")) putJsonObject("com.beeper.view_limited") { put("type", "count"); put("count", 1) }
                    if (attention != null) putJsonObject(Attention.FIELD) { put("kind", attention) }
                    putJsonObject("info") {
                        put("mimetype", sendMime); put("size", p.size)
                        p.w?.let { put("w", it) }; p.h?.let { put("h", it) }
                    }
                })
            }.onSuccess { setStatus(roomId, localId, STATUS_SENT, it) }.onFailure { setStatus(roomId, localId, STATUS_FAILED) }
        }
    }

    fun sendVoice(roomId: String, file: File, durationMs: Long, replyTo: String? = null, waveform: List<Int> = emptyList()) {
        val me = _session.value?.userId ?: return
        val mime = if (file.extension == "ogg") "audio/ogg; codecs=opus" else "audio/mp4"      // (spelled the way the Signal and WhatsApp bridges list it)
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        addLocal(roomId, Msg(localId, me, System.currentTimeMillis(), "m.audio", "Voice message", mime = mime, size = file.length(), durationMs = durationMs, voice = true, txn = txn, status = STATUS_SENDING, replyTo = replyTo))
        scope.launch {
            runCatching {
                val (mxc, enc) = uploadFor(roomId, "voice-message.${file.extension}", mime, file.length()) { file.inputStream() }
                matrix.send(roomId, "m.room.message", txn, buildJsonObject {
                    put("msgtype", "m.audio"); put("body", "Voice message"); putMedia(mxc, enc)
                    if (replyTo != null) putJsonObject("m.relates_to") { putJsonObject("m.in_reply_to") { put("event_id", replyTo) } }
                    putJsonObject("info") { put("mimetype", mime); put("size", file.length()); put("duration", durationMs) }
                    putJsonObject("org.matrix.msc1767.audio") { put("duration", durationMs); if (waveform.isNotEmpty()) putJsonArray("waveform") { waveform.forEach { add(it) } } }
                    putJsonObject("org.matrix.msc3245.voice") {}
                })
            }.onSuccess { setStatus(roomId, localId, STATUS_SENT, it) }.onFailure { setStatus(roomId, localId, STATUS_FAILED) }
            file.delete()
        }
    }

    fun sendLocation(roomId: String, lat: Double, lon: Double) {
        val me = _session.value?.userId ?: return
        val geo = "geo:%.6f,%.6f".format(java.util.Locale.US, lat, lon)
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        addLocal(roomId, Msg(localId, me, System.currentTimeMillis(), "m.location", "Location", geo = geo, txn = txn, status = STATUS_SENDING))
        scope.launch {
            runCatching {
                matrix.send(roomId, "m.room.message", txn, buildJsonObject { put("msgtype", "m.location"); put("body", "Location"); put("geo_uri", geo) })
            }.onSuccess { setStatus(roomId, localId, STATUS_SENT, it) }.onFailure { setStatus(roomId, localId, STATUS_FAILED) }
        }
    }

    // --- Scheduled send ------------------------------------------------------------

    /** Returns null on success, or a user-facing reason it failed. */
    suspend fun schedule(roomId: String, text: String, delayMs: Long): String? = try {
        val id = matrix.sendDelayed(roomId, "m.room.message", UUID.randomUUID().toString(), textContent(text, null, emptyList()), delayMs)
        val chat = _chats.value[roomId]?.let { SyncReducer.displayName(it, me) } ?: "chat"
        _scheduled.update { it + Scheduled(id, roomId, chat, text, System.currentTimeMillis() + delayMs) }
        writeJson("scheduled", ListSerializer(Scheduled.serializer()), _scheduled.value)
        setDraft(roomId, "")
        null
    } catch (e: ApiException) {
        if (e.status == 400 || e.status == 404 || e.status == 405) "Your server doesn't support scheduled messages yet (it needs Synapse with delayed events enabled)." else e.message
    } catch (e: Exception) { "Couldn't schedule: ${e.message}" }

    fun cancelScheduled(s: Scheduled) {
        _scheduled.update { l -> l.filter { it.delayId != s.delayId } }
        writeJson("scheduled", ListSerializer(Scheduled.serializer()), _scheduled.value)
        scope.launch { runCatching { matrix.cancelDelayed(s.delayId) } }
    }

    fun pruneScheduled() {
        val now = System.currentTimeMillis()
        if (_scheduled.value.any { it.whenMs < now - 60_000 }) {
            _scheduled.update { l -> l.filter { it.whenMs >= now - 60_000 } }
            writeJson("scheduled", ListSerializer(Scheduled.serializer()), _scheduled.value)
        }
    }

    // --- Drafts, stars, reminders ------------------------------------------------

    fun setDraft(roomId: String, text: String) {
        _drafts.update { if (text.isBlank()) it - roomId else it + (roomId to text) }
        writeJson("drafts", MapSerializer(String.serializer(), String.serializer()), _drafts.value)
    }

    fun draftFor(roomId: String) = _drafts.value[roomId].orEmpty()

    fun toggleStar(roomId0: String, msg: Msg) {
        val roomId = roomFor(roomId0, msg.id)
        val chat = _chats.value[roomId]
        _stars.update { l ->
            if (l.any { it.eventId == msg.id }) l.filterNot { it.eventId == msg.id }
            else l + Star(roomId, msg.id, chat?.let { SyncReducer.displayName(it, me) } ?: "", chat?.nameOf(msg.sender) ?: msg.sender, previewOf(msg), msg.ts)
        }
        writeJson("stars", ListSerializer(Star.serializer()), _stars.value)
    }

    fun remind(roomId: String, atMs: Long) {
        val name = _chats.value[roomId]?.let { SyncReducer.displayName(it, me) } ?: "a page"
        reminders.add(roomId, name, atMs)
    }

    // --- Search & link previews --------------------------------------------------

    suspend fun search(term: String, roomId: String? = null): List<SearchHit> = runCatching { matrix.search(term, roomId) }.getOrDefault(emptyList())

    /** Searches everything already on the device. [kind] narrows by media type: all, images, videos, links, files. */
    fun searchLocal(term: String, roomId: String?, kind: String): List<SearchHit> {
        val t = term.trim().lowercase()
        val url = Regex("https?://\\S+|www\\.\\S+")
        return _chats.value.values.filter { roomId == null || it.id == roomId }.flatMap { c ->
            c.messages.filter { m ->
                m.status == STATUS_SENT && when (kind) {
                    "images" -> m.type == "m.image" && !m.sticker
                    "videos" -> m.type == "m.video"
                    "files" -> m.type == "m.file"
                    "links" -> url.containsMatchIn(m.body)
                    else -> m.type != "m.poll" || true
                } && (t.isEmpty() || m.body.lowercase().contains(t))
            }.map { SearchHit(c.id, it.id, it.sender, previewOf(it).takeIf { _ -> it.type != "m.text" && it.type != "m.notice" } ?: it.body, it.ts) }
        }.sortedByDescending { it.ts }.take(200)
    }

    suspend fun preview(url: String): LinkPreview? {
        synchronized(previews) { if (previews.containsKey(url)) return previews[url] }
        val p = runCatching { matrix.previewUrl(url) }.getOrNull()
        synchronized(previews) { previews[url] = p }
        return p
    }

    // --- History & chat management -----------------------------------------------

    /** How many messages a page should have before we stop fetching older ones by ourselves. */
    private val FILL_MESSAGES = 120
    /** Messages kept per chat on this device; older ones are fetched from the server again when scrolling up. */
    private val KEEP_MESSAGES = 800
    /** Low-end device mode keeps fewer messages per chat. */
    private fun keepMessages() = if (settings.value.lowEnd) 120 else KEEP_MESSAGES

    /** When each chat was last being read above its newest messages, and which are being read that way right now. */
    private val deepAt = java.util.concurrent.ConcurrentHashMap<String, Long>()
    private val deepNow: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /** The chat screen reports whether the reader is scrolled up. Scrolling back down starts the clock for dropping the extra history. */
    fun readingOlder(roomId: String, up: Boolean) {
        if (up) { deepNow.add(roomId); deepAt[roomId] = System.currentTimeMillis() } else deepNow.remove(roomId)
    }

    /** How long pulled-in history is kept after the reader leaves it: 12 minutes, shrinking to 2 as more is pulled (500 messages = the shortest). */
    private fun poolClearMs(messages: Int): Long = (12 * 60_000L - 10 * 60_000L * ((messages - KEEP_MESSAGES) / 200f).coerceIn(0f, 1f)).toLong()

    /** Drops the history pulled in by scrolling up once it has been left alone for a while, keeping only the newest messages. */
    fun trimPulledHistory(now: Long = System.currentTimeMillis()) {
        // The page on screen is left alone (cutting its oldest message on every round moved it under you), and others are cut only once they are 20 over.
        for (c in _chats.value.values) {
            if (c.messages.size < keepMessages() + 20 || isOpenRoom(c.id) || c.id in deepNow || now - (deepAt[c.id] ?: 0L) < poolClearMs(c.messages.size)) continue
            update(c.id) { sliceNewest(it, keepMessages()) }
        }
    }

    /** Android asked for memory back: drop ready pictures, and when it is pressing, cut the pages you are not looking at to their newest messages. */
    fun trimMemory(level: Int) {
        media.trimMemory(level)
        if (level < android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND && level != android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL) return
        synchronized(previews) { previews.clear() }
        for (c in _chats.value.values) {
            if (c.messages.size <= 40 || isOpenRoom(c.id) || c.id in deepNow) continue
            update(c.id) { sliceNewest(it, 40) }
            deepAt.remove(c.id)
        }
    }

    /** [more]: keep reading further back, one page after another, for as long as it says yes (up to about 800 messages). */
    fun loadOlder(roomId: String, pages: Int = 0, more: (() -> Boolean)? = null) {
        val chat = _chats.value[roomId] ?: return
        if (chat.reachedStart) return
        if (!synchronized(loadingOlder) { loadingOlder.add(roomId) }) return
        val askedPrev = chat.prevBatch; val askedFirst = chat.messages.firstOrNull()?.id; val before = chat.messages.size
        scope.launch {
            var token: String? = null
            try {
                token = resumeToken(chat)
                val t = token
                if (t != null) {
                    val (rawEvents, end, state) = matrix.messages(roomId, t)
                    val events = decryptEvents(roomId, rawEvents)
                    deepAt[roomId] = System.currentTimeMillis()
                    // Only if the chat still ends where it did when the page was asked for. If it was reset meanwhile (a catch-up after being away, or older
                    // messages let go to save memory), gluing the page on would leave a hole before the newer messages that nothing would ever fill.
                    update(roomId) { if (SyncReducer.historyFits(it, askedPrev, askedFirst)) SyncReducer.applyHistory(it, events, end, state, me) else it }
                }
            } catch (_: Exception) {
            } finally {
                synchronized(loadingOlder) { loadingOlder.remove(roomId) }
            }
            // A page can be all bookkeeping (people joining, send statuses) or messages already showing, and add nothing to see. The list then doesn't change, so nothing
            // would ask for the next page and the history would sit there until something else (like sending a message) woke it up.
            val now = _chats.value[roomId]
            if (now != null && !now.reachedStart && (pages < 8 || (more != null && pages < 20)) && token != null && (now.messages.size < FILL_MESSAGES || now.messages.size == before || (more?.invoke() == true && pages < 20)) && (now.prevBatch ?: since) != token) loadOlder(roomId, pages + 1, more)
        }
    }

    /**
     * Where to read backwards from to get the messages before the oldest one showing. Normally the token the last page ended with. A chat that was cut back to its
     * newest messages (to save memory, or saved for the next start) has no such token: the server is asked for the place just before its oldest message, so
     * reading carries on from exactly there instead of from "now" (which read the same newest pages over again before getting anywhere).
     */
    private suspend fun resumeToken(chat: ChatState): String? {
        chat.prevBatch?.let { return it }
        chat.messages.firstOrNull { it.id.startsWith("$") }?.let { oldest -> runCatching { matrix.tokenBefore(chat.id, oldest.id) }.getOrNull()?.let { return it } }
        return since
    }

    /** Keeps a chat's newest [keep] messages. A hole still being filled stays (while any message from before it is kept); the way back to older history is read again from the oldest one kept. */
    private fun sliceNewest(c: ChatState, keep: Int): ChatState {
        val kept = c.messages.takeLast(keep)
        val gap = c.gap?.takeIf { g -> kept.any { it.ts <= g.oldTs } }
        return c.copy(messages = kept, gap = gap, prevBatch = null, reachedStart = false)
    }

    private val gapBusy = HashSet<String>()
    private val gapTries = HashMap<String, Int>()
    /**
     * Fills the hole a sync left ([ChatState.gap]) by reading backwards from it. The reader keeps what they were looking at; the missing messages appear in place.
     * Tries again a few times if the server does not answer.
     */
    fun fillGap(roomId: String) {
        val me = _session.value?.userId ?: return
        val chat = _chats.value[roomId] ?: return
        val g = chat.gap ?: return
        if (!synchronized(gapBusy) { gapBusy.add(roomId) }) return
        scope.launch {
            try {
                val (raw, end, state) = matrix.messages(roomId, g.token, 200)      // big pages: a hole after days away is thousands of events
                val events = decryptEvents(roomId, raw)
                update(roomId) { if (it.gap?.token == g.token) SyncReducer.applyGap(it, events, end, state, me) else it }
                synchronized(gapTries) { gapTries.remove(roomId) }
            } catch (e: CancellationException) { throw e } catch (_: Exception) {
                synchronized(gapTries) { gapTries[roomId] = (gapTries[roomId] ?: 0) + 1 }
            } finally {
                synchronized(gapBusy) { gapBusy.remove(roomId) }
            }
            val tries = synchronized(gapTries) { gapTries[roomId] ?: 0 }
            if (_chats.value[roomId]?.gap != null && tries < 6) { if (tries > 0) delay(2000L * tries); fillGap(roomId) }
        }
    }

    fun setTag(roomId: String, tag: String, on: Boolean, order: Double? = null) {
        val me = _session.value?.userId ?: return
        update(roomId) { c ->
            val t = if (on) c.tags + tag else c.tags - tag
            if (tag == "m.favourite") c.copy(tags = t, pinOrder = if (on) order ?: c.pinOrder else null) else c.copy(tags = t)
        }
        scope.launch { runCatching { matrix.setTag(me, roomId, tag, on, order) } }
    }

    private fun pinned() = _chats.value.values.filter { it.pinned }.sortedBy { it.pinOrder ?: Double.MAX_VALUE }

    /** Pins a chat at the end of the pin row, or unpins it. */
    fun pin(roomId: String, on: Boolean) {
        if (!on) { setTag(roomId, "m.favourite", false); return }
        val last = pinned().filter { it.id != roomId }.mapNotNull { it.pinOrder }.maxOrNull() ?: 0.0
        setTag(roomId, "m.favourite", true, last + 1.0)
    }

    /** Moves a pinned chat to [toIndex] within the pin row. */
    fun movePin(roomId: String, toIndex: Int, shown: List<String>? = null) {
        // [shown] is the pin row as it is on screen (without archived pins, merged chats as one). Every pin gets its own whole number, so a move never
        // depends on two neighbours that share a number (the bridges can set pins with no order, or all the same) and never runs out of room to halve.
        val ids = (shown ?: pinned().map { it.id }).filter { it != roomId }.toMutableList()
        ids.add(toIndex.coerceIn(0, ids.size), roomId)
        ids.forEachIndexed { i, id ->
            val group = _links.value.firstOrNull { id in it } ?: listOf(id)      // a merged row stands for several chats: they move together
            val order = (i + 1).toDouble()
            for (m in group) { val c = _chats.value[m] ?: continue; if (c.pinned && c.pinOrder != order) setTag(m, "m.favourite", true, order) }
        }
    }

    fun setLowPriority(roomId: String, on: Boolean) = (listOf(roomId) + siblingsOf(roomId)).forEach { setTag(it, "m.lowpriority", on) }
    fun addLabel(roomId: String, name: String) = setTag(roomId, ChatState.LABEL_PREFIX + name.trim(), true)
    fun removeLabel(roomId: String, name: String) = setTag(roomId, ChatState.LABEL_PREFIX + name, false)
    fun renameLabel(old: String, new: String) {
        if (new.isBlank() || new == old) return
        _chats.value.values.filter { old in it.labels }.forEach { removeLabel(it.id, old); addLabel(it.id, new) }
    }
    fun deleteLabel(name: String) = _chats.value.values.filter { name in it.labels }.forEach { removeLabel(it.id, name) }

    /** Beeper-style snooze: tuck the chat into the archive and bring it back, unread, at [atMs]. */
    fun snooze(roomId: String, atMs: Long) {
        for (id in listOf(roomId) + siblingsOf(roomId)) {
            setTag(id, "u.archived", true)
            val name = _chats.value[id]?.let { SyncReducer.displayName(it, me) } ?: "a page"
            reminders.add(id, name, atMs, snooze = true)
        }
    }

    // --- Polls, GIFs, stickers, contacts ---------------------------------------------

    fun sendPoll(roomId: String, question: String, answers: List<String>, maxSelections: Int, disclosed: Boolean) {
        val me = _session.value?.userId ?: return
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        val pollAnswers = answers.mapIndexed { i, a -> PollAnswer("a${i + 1}", a) }
        addLocal(roomId, Msg(localId, me, System.currentTimeMillis(), "m.poll", question, txn = txn, status = STATUS_SENDING, poll = PollInfo(question, pollAnswers, maxSelections, disclosed)))
        scope.launch {
            runCatching {
                matrix.send(roomId, "org.matrix.msc3381.poll.start", txn, buildJsonObject {
                    putJsonObject("org.matrix.msc3381.poll.start") {
                        put("kind", if (disclosed) "org.matrix.msc3381.poll.disclosed" else "org.matrix.msc3381.poll.undisclosed")
                        put("max_selections", maxSelections)
                        putJsonObject("question") { put("org.matrix.msc1767.text", question); put("body", question); put("msgtype", "m.text") }
                        put("answers", JsonArray(pollAnswers.map { a -> buildJsonObject { put("id", a.id); put("org.matrix.msc1767.text", a.text) } }))
                    }
                    put("org.matrix.msc1767.text", question + "\n" + pollAnswers.mapIndexed { i, a -> "${i + 1}. ${a.text}" }.joinToString("\n"))
                })
            }.onSuccess { setStatus(roomId, localId, STATUS_SENT, it) }.onFailure { setStatus(roomId, localId, STATUS_FAILED) }
        }
    }

    fun votePoll(roomId0: String, pollId: String, answerIds: List<String>) {
        val roomId = roomFor(roomId0, pollId)
        val me = _session.value?.userId ?: return
        update(roomId) { c -> c.copy(pollVotes = c.pollVotes + (pollId to ((c.pollVotes[pollId] ?: emptyMap()) + (me to answerIds)))) }
        scope.launch {
            runCatching {
                matrix.send(roomId, "org.matrix.msc3381.poll.response", UUID.randomUUID().toString(), buildJsonObject {
                    putJsonObject("m.relates_to") { put("rel_type", "m.reference"); put("event_id", pollId) }
                    putJsonObject("org.matrix.msc3381.poll.response") { put("answers", JsonArray(answerIds.map { JsonPrimitive(it) })) }
                })
            }
        }
    }

    fun endPoll(roomId0: String, pollId: String) {
        val roomId = roomFor(roomId0, pollId)
        update(roomId) { it.copy(pollEnded = it.pollEnded + pollId) }
        scope.launch {
            runCatching {
                matrix.send(roomId, "org.matrix.msc3381.poll.end", UUID.randomUUID().toString(), buildJsonObject {
                    putJsonObject("m.relates_to") { put("rel_type", "m.reference"); put("event_id", pollId) }
                    put("org.matrix.msc1767.text", "The poll has ended.")
                })
            }
        }
    }

    private fun sendBytes(roomId: String, bytes: ByteArray, name: String, mime: String, type: String, w: Int? = null, h: Int? = null, viewOnce: Boolean = false, caption: String? = null, attention: String? = null, replyTo: String? = null) {
        val me = _session.value?.userId ?: return
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        addLocal(roomId, Msg(localId, me, System.currentTimeMillis(), type, name, mime = mime, size = bytes.size.toLong(), w = w, h = h, txn = txn, status = STATUS_SENDING, caption = caption?.trim()?.ifEmpty { null }, replyTo = replyTo))
        scope.launch {
            runCatching {
                val (mxc, enc) = uploadFor(roomId, name, mime, bytes.size.toLong()) { java.io.ByteArrayInputStream(bytes) }
                matrix.send(roomId, "m.room.message", txn, buildJsonObject {
                    put("msgtype", type); put("body", caption?.trim()?.ifEmpty { null } ?: name); if (!caption.isNullOrBlank()) put("filename", name); putMedia(mxc, enc)
                    if (replyTo != null) putJsonObject("m.relates_to") { putJsonObject("m.in_reply_to") { put("event_id", replyTo) } }
                    if (viewOnce && (type == "m.image" || type == "m.video")) putJsonObject("com.beeper.view_limited") { put("type", "count"); put("count", 1) }
                    if (attention != null) putJsonObject(Attention.FIELD) { put("kind", attention) }
                    putJsonObject("info") { put("mimetype", mime); put("size", bytes.size.toLong()); w?.let { put("w", it) }; h?.let { put("h", it) } }
                })
            }.onSuccess { setStatus(roomId, localId, STATUS_SENT, it) }.onFailure { setStatus(roomId, localId, STATUS_FAILED) }
        }
    }

    fun sendGif(roomId: String, gif: Gif, caption: String? = null, replyTo: String? = null) {
        scope.launch {
            runCatching { gifs.download(gif.url) }.onSuccess { sendBytes(roomId, it, "${gif.title.ifBlank { "gif" }.take(40)}.gif", "image/gif", "m.image", gif.w.takeIf { w -> w > 0 }, gif.h.takeIf { h -> h > 0 }, caption = caption, replyTo = replyTo) }
        }
    }

    fun sendContact(roomId: String, name: String, phone: String) {
        val vcard = "BEGIN:VCARD\nVERSION:3.0\nFN:$name\nTEL;TYPE=CELL:$phone\nEND:VCARD\n"
        sendBytes(roomId, vcard.toByteArray(), "${name.replace(Regex("[^A-Za-z0-9 ._-]"), "")}.vcf", "text/vcard", "m.file")
    }

    fun stickerPacks(roomId: String?): List<StickerPack> =
        listOfNotNull(_userStickers.value?.takeIf { it.stickers.isNotEmpty() }) + (roomId?.let { _chats.value[it]?.stickerPacks }.orEmpty().filter { it.stickers.isNotEmpty() })

    fun sendSticker(roomId: String, s: Sticker) {
        val me = _session.value?.userId ?: return
        val txn = UUID.randomUUID().toString()
        val localId = "local-$txn"
        addLocal(roomId, Msg(localId, me, System.currentTimeMillis(), "m.image", s.body, mxc = s.url, mime = s.mime, w = s.w, h = s.h, sticker = true, txn = txn, status = STATUS_SENDING))
        scope.launch {
            runCatching {
                matrix.send(roomId, "m.sticker", txn, buildJsonObject {
                    put("body", s.body); put("url", s.url)
                    putJsonObject("info") { s.mime?.let { put("mimetype", it) }; s.w?.let { put("w", it) }; s.h?.let { put("h", it) } }
                })
            }.onSuccess { setStatus(roomId, localId, STATUS_SENT, it) }.onFailure { setStatus(roomId, localId, STATUS_FAILED) }
        }
    }

    /** Uploads images and adds them to your personal sticker pack. */
    suspend fun addStickers(uris: List<Uri>) {
        val me = _session.value?.userId ?: return
        val existing = _userStickers.value?.stickers.orEmpty()
        val added = uris.mapNotNull { uri ->
            runCatching {
                val p = describe(uri)
                val mxc = http.upload(p.name, p.mime, p.size) { context.contentResolver.openInputStream(uri)!! }
                Sticker(p.name.substringBeforeLast('.').replace(Regex("[^A-Za-z0-9_-]"), "_").ifEmpty { "sticker" } + "_" + (System.currentTimeMillis() % 100000), mxc, p.name.substringBeforeLast('.'), p.w, p.h, p.mime)
            }.getOrNull()
        }
        if (added.isEmpty()) return
        val all = existing + added
        _userStickers.value = StickerPack("user", "My stickers", all)
        writeJson("userStickers", StickerPack.serializer().nullable, _userStickers.value)
        runCatching {
            matrix.putAccountData(me, "im.ponies.user_emotes", buildJsonObject {
                putJsonObject("pack") { put("display_name", "My stickers") }
                putJsonObject("images") {
                    all.forEach { st ->
                        putJsonObject(st.shortcode) {
                            put("url", st.url); put("body", st.body); put("usage", JsonArray(listOf(JsonPrimitive("sticker"))))
                            putJsonObject("info") { st.mime?.let { put("mimetype", it) }; st.w?.let { put("w", it) }; st.h?.let { put("h", it) } }
                        }
                    }
                }
            })
        }
    }

    /** Show chats with the same person on different networks as one row, or split them again. Saved in your account. */
    fun setLinks(next: List<List<String>>) {
        val me = _session.value?.userId ?: return
        val ser = kotlinx.serialization.serializer<List<List<String>>>()
        _links.value = next; writeJson("links", ser, next)
        scope.launch { runCatching { matrix.putAccountData(me, "app.pager.links", buildJsonObject { put("groups", json.encodeToJsonElement(ser, next)) }) } }
    }

    /** Stars or un-stars a GIF; the list lives in your Matrix account. */
    fun toggleFavoriteGif(g: Gif) {
        val me = _session.value?.userId ?: return
        val have = _favoriteGifs.value.any { it.url == g.url }
        val next = if (have) _favoriteGifs.value.filter { it.url != g.url } else (listOf(g) + _favoriteGifs.value).take(200)
        _favoriteGifs.value = next
        writeJson("favoriteGifs", kotlinx.serialization.builtins.ListSerializer(Gif.serializer()), next)
        scope.launch { runCatching { matrix.putAccountData(me, "app.pager.favorite_gifs", buildJsonObject { put("gifs", json.encodeToJsonElement(kotlinx.serialization.builtins.ListSerializer(Gif.serializer()), next)) }) } }
    }

    /** Adds a picture from a chat to your own stickers: no re-upload, it just points at the same file. */
    fun saveAsSticker(m: Msg) {
        val me = _session.value?.userId ?: return
        val mxc = m.mxc ?: return
        val existing = _userStickers.value?.stickers.orEmpty()
        if (existing.any { it.url == mxc }) return
        val base = m.body.substringBeforeLast('.').take(40).ifEmpty { "sticker" }
        val added = Sticker(base.replace(Regex("[^A-Za-z0-9_-]"), "_") + "_" + (System.currentTimeMillis() % 100000), mxc, base, m.w, m.h, m.mime)
        val all = existing + added
        _userStickers.value = StickerPack("user", "My stickers", all)
        writeJson("userStickers", StickerPack.serializer().nullable, _userStickers.value)
        scope.launch {
            runCatching {
                matrix.putAccountData(me, "im.ponies.user_emotes", buildJsonObject {
                    putJsonObject("pack") { put("display_name", "My stickers") }
                    putJsonObject("images") {
                        all.forEach { st ->
                            putJsonObject(st.shortcode) {
                                put("url", st.url); put("body", st.body); put("usage", JsonArray(listOf(JsonPrimitive("sticker"))))
                                putJsonObject("info") { st.mime?.let { put("mimetype", it) }; st.w?.let { put("w", it) }; st.h?.let { put("h", it) } }
                            }
                        }
                    }
                })
            }
        }
    }

    fun openUrl(uri: android.net.Uri) {
        context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, uri).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    // --- Settings backup ---------------------------------------------------------------

    fun exportSettings(): String = json.encodeToString(AppSettings.serializer(), settings.value)
    fun importSettings(text: String): Boolean = runCatching {
        val s = json.decodeFromString(AppSettings.serializer(), text)
        settings.update { s }
    }.isSuccess

    /** Mutes (or unmutes) a contact: every chat of the same person, so their other number is quiet too. */
    fun setMuted(roomId: String, muted: Boolean, forMs: Long? = null) {
        for (id in listOf(roomId) + siblingsOf(roomId)) setMutedOne(id, muted, forMs)
    }

    private fun setMutedOne(roomId: String, muted: Boolean, forMs: Long? = null) {
        _muted.update { if (muted) it + roomId else it - roomId }
        muteUntil.update { if (muted && forMs != null) it + (roomId to System.currentTimeMillis() + forMs) else it - roomId }
        writeJson("muteUntil", MapSerializer(String.serializer(), Long.serializer()), muteUntil.value)
        scope.launch { runCatching { matrix.setMuted(roomId, muted) } }
    }

    private fun expireMutes() {
        val now = System.currentTimeMillis()
        muteUntil.value.filterValues { it <= now }.keys.forEach { setMutedOne(it, false) }
    }


    // --- One contact, one set of notification settings ---
    private var contactCache: Triple<Map<String, ChatState>, List<List<String>>, Map<String, List<String>>>? = null
    /** For each chat, the other chats of the same contact (merged, or the same person on another number or network). */
    private fun contacts(): Map<String, List<String>> {
        val chats = _chats.value; val links = _links.value
        contactCache?.let { if (it.first === chats && it.second === links) return it.third }
        val me = _session.value?.userId.orEmpty()
        val index = Links.contactIndex(chats.values.filter { !it.isBotRoom(me) }.map { Links.Candidate(it.id, SyncReducer.displayName(it, me), it.network, it.isGroup) }, links)
        contactCache = Triple(chats, links, index)
        return index
    }
    fun siblingsOf(roomId: String): List<String> = contacts()[roomId] ?: emptyList()
    /** A chat's notification settings: its own, else those of the same contact's other chats. */
    fun chatNotifPrefs(roomId: String): ChatNotifPrefs {
        val all = settings.value.notifChat
        return all[roomId] ?: siblingsOf(roomId).firstNotNullOfOrNull { all[it] } ?: ChatNotifPrefs()
    }
    /** Changes a contact's notification settings on all of their chats at once. */
    fun setChatNotif(roomId: String, n: ChatNotifPrefs) {
        val ids = listOf(roomId) + siblingsOf(roomId)
        settings.update { copy(notifChat = ids.fold(notifChat) { m, id -> if (n.isDefault) m - id else m + (id to n) }) }
    }

    suspend fun members(roomId: String): Map<String, String> = runCatching { matrix.joinedMembers(roomId) }.getOrDefault(emptyMap())

    fun rename(roomId: String, name: String) {
        update(roomId) { it.copy(name = name) }
        scope.launch { runCatching { matrix.rename(roomId, name) } }
    }

    /** Takes a page out of Pager. With [atSource], the bridge is first asked to delete the conversation on its own network too (Signal, WhatsApp, Google Messages). */
    fun leave(roomId: String, atSource: Boolean = false) {
        _chats.update { it - roomId }
        scope.launch {
            if (atSource) {
                runCatching { matrix.send(roomId, "com.beeper.delete_chat", UUID.randomUUID().toString(), buildJsonObject { put("delete_for_everyone", false) }) }
                delay(2500)
            }
            runCatching { matrix.leave(roomId) }
        }
    }

    /** Loads the whole history of every page onto this phone, one page at a time. [onProgress] gets (pages finished, pages in all). */
    suspend fun loadEveryHistory(onProgress: (Int, Int) -> Unit) {
        val ids = _chats.value.values.filter { !it.reachedStart }.sortedByDescending { it.lastTs }.map { it.id }
        ids.forEachIndexed { i, id -> onProgress(i, ids.size); loadWholeHistory(id) }
        onProgress(ids.size, ids.size)
    }

    /** A page asked to show the messages from one day (the day labels and Page info): the page's screen picks this up, loads that far back and scrolls there. */
    val jumpDate = MutableStateFlow<Pair<String, Long>?>(null)

    /**
     * Loads older messages of a page onto this phone, as far back as the server has them, or (with [until]) just far enough to reach that moment.
     * Returns true when the start was reached.
     */
    suspend fun loadWholeHistory(roomId: String, until: Long? = null, onProgress: (Int) -> Unit = {}): Boolean {
        repeat(600) {
            val chat = _chats.value[roomId] ?: return false
            if (chat.reachedStart) return true
            if (until != null && chat.messages.firstOrNull()?.let { it.ts < until } == true) return false
            // (A page cut back to save memory has no token: reading carries on from its oldest message, not from "now".)
            val token = resumeToken(chat) ?: return false
            val askedPrev = chat.prevBatch; val askedFirst = chat.messages.firstOrNull()?.id
            var dropped = false
            try {
                val (rawEvents, end, state) = matrix.messages(roomId, token, 200)
                val events = decryptEvents(roomId, rawEvents)
                update(roomId) { if (SyncReducer.historyFits(it, askedPrev, askedFirst)) SyncReducer.applyHistory(it, events, end, state, _session.value?.userId ?: "") else { dropped = true; it } }
            } catch (c: CancellationException) { throw c } catch (_: Exception) { return false }
            val now = _chats.value[roomId]; onProgress(now?.messages?.size ?: 0)
            if (dropped) return@repeat // the page changed while we waited: ask again from where it is now
            if (now != null && (now.prevBatch ?: since) == token) return now.reachedStart
        }
        return _chats.value[roomId]?.reachedStart == true
    }

    // --- Bridges -------------------------------------------------------------------

    suspend fun refreshBridges() {
        if (_session.value == null) return
        runCatching { pager.networks() }.onSuccess { applyIdentity(it); _bridges.value = it; scope.launch { loadPhonebook(it) }; warnLost(it); scope.launch { warnUpdates(it) } }
    }

    /** Admins: the weekly bridge update changed something, so say so (once per update). */
    private suspend fun warnUpdates(nets: List<Network>) {
        val s = settings.value
        if (!_isAdmin.value || !s.updateAlerts || !s.notifEnabled) return
        val entries = runCatching { pager.adminBridgeUpdates() }.getOrNull() ?: return
        val seen = readJson("updatesSeen", kotlinx.serialization.serializer<String>(), "")
        val fresh = AccountAlerts.freshUpdates(seen.ifEmpty { null }, entries)
        entries.lastOrNull()?.let { writeJson("updatesSeen", kotlinx.serialization.serializer<String>(), it.at) }
        fresh.forEach { Notifier.bridgesUpdated(context, it) { id -> nets.firstOrNull { n -> n.id == id }?.name ?: id } }
    }

    private val lostSer get() = kotlinx.serialization.builtins.SetSerializer(kotlinx.serialization.serializer<String>())
    /** A login that just broke (Google ended the pairing, say) raises a notification, once, whether or not the app is open. */
    private fun warnLost(nets: List<Network>) {
        val (remembered, fresh) = AccountAlerts.newlyLost(readJson("lostLogins", lostSer, emptySet()), nets)
        writeJson("lostLogins", lostSer, remembered)
        val s = settings.value
        if (fresh.isNotEmpty() && s.accountAlerts && s.notifEnabled) fresh.forEach { Notifier.accountLost(context, it) }
    }

    // Names for bare phone numbers come from your phone's contacts and your bridges' contact lists (WhatsApp, Signal and Google Messages know your address book).
    private var bookAt = 0L
    private var contactChunks = 0

    /** Contacts you bring (your phone's) sync to your account in chunks, so web and desktop show the same names. */
    @Volatile private var contactsWrittenAt = 0L
    /** [force]: you just allowed access to your contacts. Otherwise at most one save every ten minutes, whatever happens (a safety net against two devices answering each other). */
    suspend fun syncContacts(force: Boolean = false) {
        val me = _session.value?.userId ?: return
        if (!force && System.currentTimeMillis() - contactsWrittenAt < 10 * 60_000L) return
        contactsWrittenAt = System.currentTimeMillis()
        val rows = Names.ownContacts(); val size = 500
        val count = maxOf(1, (rows.size + size - 1) / size)
        for (i in 0 until maxOf(count, contactChunks)) {
            runCatching {
                matrix.putAccountData(me, "app.pager.contacts.$i", buildJsonObject {
                    put("rows", JsonArray(rows.drop(i * size).take(size).map { (n, nm) -> JsonArray(listOf(JsonPrimitive(n), JsonPrimitive(nm))) }))
                    put("chunks", count)
                })
            }
        }
        contactChunks = count
    }
    private suspend fun loadPhonebook(nets: List<Network>) {
        if (Names.loadDevice(context)) syncContacts()
        if (System.currentTimeMillis() - bookAt < 30 * 60_000L) return
        bookAt = System.currentTimeMillis()
        for (n in nets) for (l in n.logins) runCatching { pager.contacts(n.id, l.id) }.onSuccess { cs -> Names.add(cs.mapNotNull { c -> c.detail?.let { it to c.name } }) }
    }

    /** localpart escaping used by the bridges for ghost user ids (uppercase and odd characters are escaped). */
    private fun escLocalpart(s: String) = buildString {
        for (c in s) when {
            c in 'a'..'z' || c in '0'..'9' || c in "-./=" -> append(c)
            c == '_' -> append("__")
            c in 'A'..'Z' -> append('_').append(c.lowercaseChar())
            else -> append('=').append(c.code.toString(16).padStart(2, '0'))
        }
    }

    private fun restoreIdentity() {
        val names = prefs.getStringSet("identity.names", null) ?: return
        SyncReducer.setOwnIdentity(names, prefs.getStringSet("identity.ids", emptySet()).orEmpty())
    }

    /**
     * Who you are on each connected network. It only ever grows: a login that drops out for a while (a network disconnecting, a bridge restarting and
     * answering with an empty list) must not count as a change, because every change starts the whole app over. Only a genuinely new account does.
     */
    private fun applyIdentity(nets: List<Network>) {
        val domain = _session.value?.userId?.substringAfter(':', "") ?: ""
        val names = sortedSetOf<String>().apply { addAll(prefs.getStringSet("identity.names", null).orEmpty()) }
        val ids = sortedSetOf<String>().apply { addAll(prefs.getStringSet("identity.ids", null).orEmpty()) }
        for (n in nets) for (l in n.logins) {
            ids.add("@${n.id}_${escLocalpart(l.id)}:$domain")
            if (l.name.isNotBlank()) names.add(l.name)
            if (l.profileName.isNotBlank()) names.add(l.profileName)
        }
        if (names.isEmpty() && ids.isEmpty()) return   // nothing known about you yet: nothing to learn from
        val key = names.joinToString("|") + "##" + ids.joinToString("|")
        if (key == prefs.getString("identity.key", "")) return
        prefs.edit().putString("identity.key", key).putStringSet("identity.names", names).putStringSet("identity.ids", ids).apply()
        SyncReducer.setOwnIdentity(names, ids)
        // Messages already loaded were attributed before we knew who you are on that network: start over once.
        val s = _session.value ?: return
        syncJob?.cancel()
        since = null; _chats.value = emptyMap(); _synced.value = false; cacheFile.delete()
        // Encryption keeps running: stopping it here and cutting its restart short left a phone unable to read anything until the app was reopened.
        syncJob = scope.launch { if (e2ee == null) kotlinx.coroutines.withTimeoutOrNull(90_000) { startE2ee(s) }; syncLoop(s) }
    }

    private suspend fun bridgeLoop() {
        while (scope.isActive) {
            if (appInForeground) refreshBridges()
            pruneScheduled()
            delay(120_000)
        }
    }

    // --- Session -----------------------------------------------------------------

    /** Deletes the account (needs the password) and clears this phone. */
    suspend fun deleteProfile(password: String): Result<Unit> = runCatching {
        val me = _session.value?.userId ?: error("Not signed in")
        matrix.deactivate(me, password)
        signOutLocal()
    }

    fun signOut() {
        scope.launch { kotlinx.coroutines.withTimeoutOrNull(2500) { runCatching { matrix.logout() } }; signOutLocal() }
    }

    /** [wipeKeys] is true when you signed out yourself (it said so first); false when the server ended the sign-in, so the keys are not thrown away by something you did not choose. */
    private fun signOutLocal(wipeKeys: Boolean = true) {
        syncJob?.cancel()
        retryJob?.cancel(); e2ee?.close(); e2ee = null; waiting.clear(); memberCache.clear(); transcripts.forgetAll()
        if (wipeKeys) runCatching { File(context.filesDir, "e2ee").deleteRecursively() }
        _encryption.value = EncryptionStatus()
        prefs.edit().remove("token").remove("userId").remove("deviceId").remove("identity.key").remove("identity.names").remove("identity.ids").apply()
        SyncReducer.setOwnIdentity(emptyList(), emptyList())
        http.token = null
        since = null
        cacheFile.delete()
        media.clear()
        autoSave.turnOff()      // (another account must not fill this one's folder)
        _chats.value = emptyMap()
        _muted.value = emptySet()
        _bridges.value = emptyList()
        _isAdmin.value = false
        _synced.value = false
        _session.value = null
    }

    fun clearCache() { media.clear() }

    /** Throws away what this phone has saved and reads everything from the server again. For when this phone has fallen out of step. */
    fun resyncFromServer() {
        syncJob?.cancel()
        synchronized(cacheLock) { since = null; chatsSince = null; _chats.value = emptyMap() }
        _synced.value = false
        runCatching { cacheFile.delete() }
        ensureSyncing()
    }
    fun cacheSize(): Long = File(context.cacheDir, "media").walkTopDown().filter { it.isFile }.sumOf { it.length() }

    // Resumes the saved sign-in. Last on purpose: starting it any earlier let a background thread use fields that were not set up yet,
    // which crashed the app on slow phones.
    init {
        val base = prefs.getString("baseUrl", null)
        val token = prefs.getString("token", null)
        val user = prefs.getString("userId", null)
        if (base != null && token != null && user != null) begin(Session(base, token, user))
        scope.launch { persistLoop() }
        scope.launch { bridgeLoop() }
    }
}
