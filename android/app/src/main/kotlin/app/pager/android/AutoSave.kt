package app.pager.android

import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Uri
import android.provider.DocumentsContract
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.sample
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Which messages' files go into the folder, and what they are called (the same rules as the desktop's autosave-rules.ts). */
fun wantsSaving(m: Msg, me: String, since: Long, done: Set<String>): Boolean =
    (m.type == "m.image" || m.type == "m.video") && !m.sticker && m.mxc != null && m.id.startsWith("$") && m.sender != me && m.ts >= since && m.id !in done

/** Keeps the newest [cap] saved files; returns the new starting point, moved past what fell off so it is never saved a second time. */
fun forgetOldest(saved: MutableSet<String>, since: Long, cap: Int = 5000): Long {
    if (saved.size <= cap) return since
    val drop = saved.sortedBy { it.substringBefore('|').toLongOrNull() ?: 0L }.take(saved.size - cap)
    saved.removeAll(drop.toSet())
    return maxOf(since, (drop.last().substringBefore('|').toLongOrNull() ?: 0L) + 1)
}

private val EXT = mapOf("image/jpeg" to "jpg", "image/png" to "png", "image/gif" to "gif", "image/webp" to "webp", "image/heic" to "heic", "video/mp4" to "mp4", "video/webm" to "webm", "video/quicktime" to "mov", "video/3gpp" to "3gp")
/** The only kinds of file auto-download writes: the sender chooses the type and the name, and must not be able to put a program in your folder. */
private val MEDIA_EXT = Regex("jpe?g|png|gif|webp|heic|heif|avif|bmp|mp4|m4v|webm|mov|3gp|mkv|avi")
/** The type the folder is told: a picture or video type, whatever the sender claimed. */
fun saveMime(m: Msg): String = m.mime?.takeIf { it in EXT } ?: if (m.type == "m.video") "video/mp4" else "image/jpeg"
fun saveName(m: Msg, chat: String, zone: ZoneId = ZoneId.systemDefault()): String {
    val at = DateTimeFormatter.ofPattern("yyyy-MM-dd_HH-mm-ss").format(Instant.ofEpochMilli(m.ts).atZone(zone))
    val found = EXT[m.mime] ?: Regex("\\.([A-Za-z0-9]{2,5})$").find(m.body)?.groupValues?.get(1)?.lowercase().orEmpty()
    val ext = if (MEDIA_EXT.matches(found)) found else if (m.type == "m.video") "mp4" else "jpg"
    val who = chat.replace(Regex("[^\\p{L}\\p{N} _-]"), "").trim().take(40).ifEmpty { "chat" }
    return "${at}_${who}_${m.id.filter { it.isLetterOrDigit() && it.code < 128 }.take(6)}.$ext"
}

/**
 * "Auto-download photos and videos": every picture and video others send, from the moment it is switched on, is written into the folder you picked
 * (asked once, with the phone's own folder picker). Follows the data settings: nothing in Low data, and only on Wi-Fi when media is set to Wi-Fi only.
 */
class AutoSave(private val context: Context, private val scope: CoroutineScope, private val media: MediaLoader) {
    private val prefs = context.getSharedPreferences("autosave", Context.MODE_PRIVATE)
    private val _folder = MutableStateFlow(prefs.getString("tree", null))
    /** The picked folder's address, or null when it is off. */
    val folder: StateFlow<String?> = _folder

    /** The folder's own name, to show in settings. */
    fun folderName(tree: String): String = runCatching { DocumentsContract.getTreeDocumentId(Uri.parse(tree)).substringAfter(':').ifEmpty { "Phone storage" } }.getOrDefault("the picked folder")

    fun turnOn(tree: Uri, me: String) {
        // (A folder provider that does not let the app keep its access: it stays off.)
        if (runCatching { context.contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }.isFailure) return
        val e = prefs.edit().putString("tree", tree.toString())
        // Picking another folder keeps what has been saved; switching it on starts from now.
        if (_folder.value == null || prefs.getString("user", null) != me) e.putString("user", me).putLong("since", System.currentTimeMillis()).putStringSet("done", emptySet())
        e.apply()
        _folder.value = tree.toString()
    }

    fun turnOff() {
        _folder.value?.let { runCatching { context.contentResolver.releasePersistableUriPermission(Uri.parse(it), Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) } }
        prefs.edit().clear().apply()
        _folder.value = null
    }

    private val scanned = HashMap<String, List<Msg>>()     // the message list of each page as last looked through
    private val failed = HashMap<String, Int>()
    private var last: String? = null

    @OptIn(FlowPreview::class)
    fun start(chats: StateFlow<Map<String, ChatState>>, settings: () -> AppSettings, me: () -> String?, title: (ChatState) -> String, note: (String) -> Unit) {
        val wake = MutableStateFlow(0)
        scope.launch { while (true) { delay(5 * 60_000L); wake.value++ } }     // (another try for whatever could not be fetched or written, or waited for Wi-Fi)
        scope.launch(Dispatchers.Default) {
            var woke = 0
            combine(chats, _folder, wake) { c, f, w -> Triple(c, f, w) }.sample(1000).collect { (all, tree, w) ->
                if (w != woke) { woke = w; scanned.clear() }
                // Whatever goes wrong in here must never take the app down: it is noted and tried again.
                try { pass(all, tree, settings(), me(), title, note) }
                catch (e: CancellationException) { throw e }
                catch (e: Exception) { scanned.clear(); note("auto-download: ${e.javaClass.simpleName}: ${e.message.orEmpty().take(80)}") }
            }
        }
    }

    private suspend fun pass(all: Map<String, ChatState>, tree: String?, s: AppSettings, user: String?, title: (ChatState) -> String, note: (String) -> Unit) {
        if (tree == null) { scanned.clear(); last = null; return }
        if (user == null || prefs.getString("user", null) != user) return
        if (s.lowData) return
        if (s.autoDownload == "wifi" && context.getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered == true) return
        if (tree != last) { scanned.clear(); last = tree }
        // (Nothing to do, and no need to read the saved list, unless some page's messages have changed: this runs every second while messages arrive.)
        val changed = all.values.filter { scanned[it.id] !== it.messages }
        if (changed.isEmpty()) return
        var since = prefs.getLong("since", Long.MAX_VALUE)
        // Each saved file is kept as "when it was sent|its id".
        val saved = prefs.getStringSet("done", emptySet()).orEmpty().toMutableSet()
        val done = saved.mapTo(HashSet()) { it.substringAfter('|') }
        for (chat in changed) {
            scanned[chat.id] = chat.messages
            for (m in chat.messages) {
                if (_folder.value != tree) return
                if (!wantsSaving(m, user, since, done) || (failed[m.id] ?: 0) >= 12) continue     // (one try every five minutes: an hour)
                val problem = write(Uri.parse(tree), saveName(m, title(chat)), m)
                if (_folder.value != tree) return
                if (problem != null) { failed[m.id] = (failed[m.id] ?: 0) + 1; note("auto-download: could not save a file: $problem"); continue }
                done.add(m.id); saved.add("${m.ts}|${m.id}")
                since = forgetOldest(saved, since)
                prefs.edit().putStringSet("done", HashSet(saved)).putLong("since", since).apply()
            }
        }
    }

    /** Null when it was written; otherwise what went wrong. */
    private suspend fun write(tree: Uri, name: String, m: Msg): String? {
        val source = media.fetch(m.mxc ?: return "no address") ?: return "the file could not be fetched"
        return withContext(Dispatchers.IO) {
            runCatching {
                val dir = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
                val mime = saveMime(m)
                val file = DocumentsContract.createDocument(context.contentResolver, dir, mime, name) ?: error("the folder did not take a new file")
                try { context.contentResolver.openOutputStream(file)!!.use { out -> source.inputStream().use { it.copyTo(out) } } }
                catch (e: Exception) { runCatching { DocumentsContract.deleteDocument(context.contentResolver, file) }; throw e }
            }.exceptionOrNull()?.let { "${it.javaClass.simpleName}: ${it.message.orEmpty().take(80)}" }
        }
    }
}
