package app.pager.android

import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset

class QuickExtrasTest {
    @Test fun pickedDayStartsAtLocalMidnight() {
        val picked = LocalDate.of(2026, 3, 9).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
        for (zone in listOf("America/New_York", "Pacific/Auckland", "UTC").map(ZoneId::of))
            assertEquals(LocalDate.of(2026, 3, 9).atStartOfDay(zone).toInstant().toEpochMilli(), dayStartFromPicker(picked, zone))
    }
    @Test fun savedRepliesDropEmptiesAndRepeats() {
        assertEquals(listOf("On my way", "OK"), savedReplies(" On my way |OK\nOK\n| "))
    }
}
