package app.pager.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

class AutoSaveTest {
    private val photo = Msg(id = "\$abc123def", sender = "@bob:x", ts = 1000, type = "m.image", body = "photo.png", mxc = "mxc://x/y", mime = "image/png")

    @Test fun takesOthersNewPhotosAndVideosOnce() {
        assertTrue(wantsSaving(photo, "@me:x", 500, emptySet()))
        assertTrue(wantsSaving(photo.copy(type = "m.video"), "@me:x", 500, emptySet()))
        for (skip in listOf(photo.copy(type = "m.file"), photo.copy(sticker = true), photo.copy(sender = "@me:x"), photo.copy(ts = 100), photo.copy(id = "local-1"), photo.copy(mxc = null)))
            assertFalse(wantsSaving(skip, "@me:x", 500, emptySet()))
        assertFalse(wantsSaving(photo, "@me:x", 500, setOf("\$abc123def")))
    }
    @Test fun namesByDateAndChatWithoutPathCharacters() {
        assertEquals("1970-01-01_00-00-01_Sam  Carter_abc123.png", saveName(photo, "Sam / ../Carter 🎉", ZoneId.of("UTC")))
        assertEquals("1970-01-01_00-00-01_chat_abc123.mp4", saveName(photo.copy(type = "m.video", mime = null, body = "clip"), "", ZoneId.of("UTC")))
    }

    @Test fun whatFallsOffTheSavedListIsNotSavedAgain() {
        val saved = mutableSetOf("10|\$a", "20|\$b", "30|\$c", "40|\$d")
        assertEquals(11L, forgetOldest(saved, 0L, 3))
        assertEquals(setOf("20|\$b", "30|\$c", "40|\$d"), saved)
    }
}
