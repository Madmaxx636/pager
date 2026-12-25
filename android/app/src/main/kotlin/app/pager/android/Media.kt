package app.pager.android

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.LruCache
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File

/** Loads Matrix media with auth, downsampled and cached in memory. Files are cached on disk. */
class MediaLoader(private val context: Context, private val http: Http) {
    // Pictures kept ready: an eighth of the app's memory, never more than 24 MB (half that in Low-end mode).
    private val bitmapBudget = (Runtime.getRuntime().maxMemory() / 8).toInt().coerceIn(8 shl 20, 24 shl 20)
    private val bitmaps = object : LruCache<String, Bitmap>(bitmapBudget) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }
    private val dir = File(context.cacheDir, "media").apply { mkdirs() }
    private val locks = HashMap<String, Mutex>()

    init { Thread { sweep() }.start() }

    private val lastSweep = java.util.concurrent.atomic.AtomicLong(0)
    /**
     * Downloaded pictures and files live on disk and go after six hours; the folder is also kept under 300 MB (the oldest go first). This used to run only
     * when the app started, and the background service keeps it running for days, so the folder (decrypted copies of encrypted attachments included) only grew.
     */
    private fun sweep() {
        lastSweep.set(System.currentTimeMillis())
        runCatching {
            val cutoff = System.currentTimeMillis() - 6L * 3600_000
            dir.walkBottomUp().filter { it.isFile && it.lastModified() < cutoff }.forEach { it.delete() }
            val left = dir.walkBottomUp().filter { it.isFile }.sortedBy { it.lastModified() }.toMutableList()
            var total = left.sumOf { it.length() }
            while (total > 300L shl 20 && left.isNotEmpty()) { val f = left.removeAt(0); total -= f.length(); f.delete() }
        }
    }
    /** Hourly, from whatever is being downloaded. */
    private fun sweepIfDue() { if (System.currentTimeMillis() - lastSweep.get() > 3600_000L && lastSweep.getAndSet(System.currentTimeMillis()) != 0L) Thread { sweep() }.start() }

    private fun mxcParts(mxc: String): Pair<String, String>? =
        Regex("^mxc://([^/]+)/(.+)$").find(mxc)?.destructured?.let { it.component1() to it.component2() }

    /** [thumb] > 0 requests a server-side thumbnail of that many pixels (fast and small); 0 loads the original. */
    /** Set by the app: true in low data mode, when pictures are fetched at about half size. */
    @Volatile var lowData: () -> Boolean = { false }
    /** True in Low-end mode: fewer pictures kept ready, and photos decoded with half the memory per pixel. */
    @Volatile var lowEnd: () -> Boolean = { false }

    /** Android asked for memory back (see [android.content.ComponentCallbacks2]). */
    fun trimMemory(level: Int) {
        val size = bitmaps.maxSize()
        when {
            level >= android.content.ComponentCallbacks2.TRIM_MEMORY_BACKGROUND || level == android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL -> bitmaps.evictAll()
            level >= android.content.ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN -> bitmaps.trimToSize(size / 4)
            level >= android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW -> bitmaps.trimToSize(size / 2)
        }
    }

    suspend fun bitmap(mxc: String, thumbWanted: Int): Bitmap? {
        val thumb = if (thumbWanted > 0 && lowData()) maxOf(48, thumbWanted / 2) else thumbWanted
        val key = "$mxc|$thumb"
        val small = lowEnd()
        val budget = if (small) bitmapBudget / 2 else bitmapBudget
        if (bitmaps.maxSize() != budget) bitmaps.resize(budget)
        bitmaps.get(key)?.let { return it }
        val file = fetch(mxc, thumb) ?: return null
        return withContext(Dispatchers.Default) {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, bounds)
            val target = if (thumb > 0) thumb else 2048
            var sample = 1
            while (bounds.outWidth / (sample * 2) >= target && bounds.outHeight / (sample * 2) >= target) sample *= 2
            // (A JPEG has no see-through parts, so two bytes a pixel is enough on a low-end phone.)
            BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample; if (small && bounds.outMimeType == "image/jpeg") inPreferredConfig = Bitmap.Config.RGB_565 })
        }?.also { bitmaps.put(key, it) }
    }

    /** Downloads (or reuses) the file on disk. */
    suspend fun fetch(mxc: String, thumb: Int = 0): File? {
        // End-to-end encrypted attachment: the server holds only scrambled bytes (so no server thumbnails); download, then unscramble.
        MediaCrypt.infoFor(mxc)?.let { enc ->
            val name = "dec_" + mxc.replace(Regex("[^A-Za-z0-9._-]"), "_")
            val out = File(dir, name)
            if (out.exists() && out.length() > 0) return out
            val raw = fetchRaw(mxc, 0) ?: run { noteFailure(mxc, "the server did not give the file"); return null }
            return withContext(Dispatchers.IO) {
                runCatching { MediaCrypt.decrypt(raw, out, enc); failures.remove(mxc); out }
                    .onFailure { noteFailure(mxc, "could not unlock it (${it.javaClass.simpleName}: ${it.message})") }.getOrNull()
            }
        }
        return fetchRaw(mxc, thumb).also { if (it == null) noteFailure(mxc, "the server did not give the file") else failures.remove(mxc) }
    }

    /** Why a picture could not be shown, by mxc address (for a message in the bubble instead of a blank one). */
    val failures = java.util.concurrent.ConcurrentHashMap<String, String>()
    private fun noteFailure(mxc: String, why: String) { if (failures.size > 300) failures.clear(); failures[mxc] = why }

    private suspend fun fetchRaw(mxc: String, thumb: Int): File? {
        val (server, id) = mxcParts(mxc) ?: return null
        val name = "${server}_$id${if (thumb > 0) "_t$thumb" else ""}".replace(Regex("[^A-Za-z0-9._-]"), "_")
        val file = File(dir, name)
        if (file.exists() && file.length() > 0) return file
        sweepIfDue()
        val lock = synchronized(locks) { locks.getOrPut(name) { Mutex() } }
        return try { lock.withLock {
            if (file.exists() && file.length() > 0) return@withLock file
            runCatching {
                val path = if (thumb > 0) "/_matrix/client/v1/media/thumbnail/$server/$id?width=$thumb&height=$thumb&method=scale"
                else "/_matrix/client/v1/media/download/$server/$id"
                http.getRaw(path).use { res ->
                    if (!res.isSuccessful) return@withLock null
                    withContext(Dispatchers.IO) {
                        val tmp = File(dir, "$name.part")
                        res.body!!.byteStream().use { input -> tmp.outputStream().use { input.copyTo(it) } }
                        tmp.renameTo(file)
                    }
                }
                file
            }.getOrNull()
        } } finally { synchronized(locks) { locks.remove(name) } }
    }

    /** Downloads the file and hands it to whichever app opens that type. */
    suspend fun open(mxc: String, name: String, mime: String?): Boolean {
        val src = fetch(mxc) ?: return false
        val shared = File(dir, "open").apply { mkdirs() }.let { File(it, name.replace(Regex("[^A-Za-z0-9._ -]"), "_").ifEmpty { "file" }) }
        withContext(Dispatchers.IO) { src.copyTo(shared, overwrite = true) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", shared)
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime ?: "*/*").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching { context.startActivity(intent) }.isSuccess
    }

    /** Hands the file to the system share sheet. */
    suspend fun share(mxc: String, name: String, mime: String?): Boolean {
        val src = fetch(mxc) ?: return false
        val shared = File(dir, "open").apply { mkdirs() }.let { File(it, name.replace(Regex("[^A-Za-z0-9._ -]"), "_").ifEmpty { "file" }) }
        withContext(Dispatchers.IO) { src.copyTo(shared, overwrite = true) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", shared)
        val send = Intent(Intent.ACTION_SEND).setType(mime ?: "*/*").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        return runCatching { context.startActivity(Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
    }

    /** Saves a photo into the gallery (Pictures/Pager). Works without extra permission on Android 10+. */
    suspend fun saveToGallery(mxc: String, name: String, mime: String?): Boolean {
        if (android.os.Build.VERSION.SDK_INT < 29) return false
        val src = fetch(mxc) ?: return false
        return withContext(Dispatchers.IO) {
            runCatching {
                val values = android.content.ContentValues().apply {
                    put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, name.ifEmpty { "pager-${System.currentTimeMillis()}.jpg" })
                    put(android.provider.MediaStore.Images.Media.MIME_TYPE, mime ?: "image/jpeg")
                    put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Pager")
                }
                val uri = context.contentResolver.insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)!!
                context.contentResolver.openOutputStream(uri)!!.use { out -> src.inputStream().use { it.copyTo(out) } }
            }.isSuccess
        }
    }

    /** Saves any file into the phone's Downloads folder (Android 10+, no permission needed). */
    suspend fun saveToDownloads(mxc: String, name: String, mime: String?): Boolean {
        if (android.os.Build.VERSION.SDK_INT < 29) return false
        val src = fetch(mxc) ?: return false
        return withContext(Dispatchers.IO) {
            runCatching {
                val values = android.content.ContentValues().apply {
                    put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifEmpty { "pager-${System.currentTimeMillis()}" })
                    put(android.provider.MediaStore.Downloads.MIME_TYPE, mime ?: "application/octet-stream")
                    put(android.provider.MediaStore.Downloads.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS)
                }
                val uri = context.contentResolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)!!
                context.contentResolver.openOutputStream(uri)!!.use { out -> src.inputStream().use { it.copyTo(out) } }
            }.isSuccess
        }
    }

    fun clear() { bitmaps.evictAll(); dir.deleteRecursively(); dir.mkdirs() }
}

data class Picked(val uri: Uri, val name: String, val mime: String, val size: Long, val w: Int?, val h: Int?)

/** Plays one voice message at a time. */
class AudioController(private val media: MediaLoader) {
    private var player: android.media.MediaPlayer? = null
    val playing = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)

    suspend fun toggle(id: String, mxc: String) {
        if (playing.value == id) { stop(); return }
        stop()
        val file = media.fetch(mxc) ?: return
        val p = android.media.MediaPlayer()
        runCatching {
            p.setDataSource(file.path)
            p.setOnCompletionListener { stop() }
            p.prepare(); p.start()
            player = p; playing.value = id
        }.onFailure { p.release() }
    }

    fun stop() {
        runCatching { player?.stop() }; player?.release(); player = null; playing.value = null
    }
}
