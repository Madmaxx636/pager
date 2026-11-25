package app.pager.android

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class E2eeBodiesTest {
    private fun parse(s: String) = Json.parseToJsonElement(s)

    @Test fun nullsAreRemovedEverywhere() {
        val clean = E2eeBodies.stripNulls(parse("""{"device_keys":null,"one_time_keys":{"a":{"k":"v","x":null}},"list":[{"n":null,"m":1}]}""")) as JsonObject
        assertFalse(clean.containsKey("device_keys"))
        assertEquals("""{"one_time_keys":{"a":{"k":"v"}},"list":[{"m":1}]}""", clean.toString())
    }

    @Test fun toDeviceBodiesAreWrappedOnce() {
        val inner = """{"@bob:x":{"DEV":{"algorithm":"m.olm.v1"}}}"""
        assertEquals("""{"messages":$inner}""", E2eeBodies.toDevice(parse(inner)).toString())
        assertEquals("""{"messages":$inner}""", E2eeBodies.toDevice(parse("""{"messages":$inner}""")).toString())
        assertTrue(E2eeBodies.toDevice(parse("""{"messages":{"@a:x":{"D":null}}}""")).toString().contains("\"D\"").not())
    }

    // The library reads the to-device part of a sync as {"events": [...]}. A bare array parses only while it is empty: with an event in it the library reads that event as the whole
    // list ("invalid type: map, expected a sequence at line 1 column 1") and loses the whole batch, which is where new encryption keys arrive.
    @Test fun toDeviceEventsAreHandedOverInsideAnEventsObject() {
        val ev1 = """{"type":"m.room.encrypted","sender":"@bob:x","content":{"algorithm":"m.olm.v1.curve25519-aes-sha2","ciphertext":{"k":{"type":0,"body":"AA"}}}}"""
        val ev2 = """{"type":"m.room_key_request","sender":"@bob:x","content":{"action":"request"}}"""
        val out = parse(E2eeBodies.syncToDevice(parse("[$ev1,$ev2]"))) as JsonObject
        assertEquals(setOf("events"), out.keys)                                   // an object, never the bare array
        val events = out["events"] as kotlinx.serialization.json.JsonArray
        assertEquals(2, events.size)
        assertEquals(parse(ev1), events[0]); assertEquals(parse(ev2), events[1])  // the events themselves are untouched
    }

    @Test fun noToDeviceEventsStillGivesAnEventsObject() {
        assertEquals("""{"events":[]}""", E2eeBodies.syncToDevice(null))
        assertEquals("""{"events":[]}""", E2eeBodies.syncToDevice(parse("[]")))
        assertEquals("""{"events":[]}""", E2eeBodies.syncToDevice(parse("""{"events":[1]}""")))    // not a list: nothing is passed on rather than something the library cannot read
    }

    @Test fun onlyEventObjectsAreHandedOver() {
        assertEquals("""{"events":[{"type":"a"}]}""", E2eeBodies.syncToDevice(parse("""[1,"x",null,{"type":"a"},[2]]""")))
    }

    @Test fun aBackupBecomesAListOfKeysThatNameTheirRoomAndSession() {
        val backup = parse("""{"!r1:x":{"S1":{"session_key":"a","algorithm":"m.megolm.v1.aes-sha2"},"S2":{"session_key":"b"}},"!r2:x":{"S3":{"session_key":"c"}}}""") as JsonObject
        val out = E2eeBodies.backupToExport(backup)
        assertEquals(3, out.size)
        assertEquals("""{"session_key":"a","algorithm":"m.megolm.v1.aes-sha2","room_id":"!r1:x","session_id":"S1"}""", out[0].toString())
        assertEquals("""{"session_key":"c","room_id":"!r2:x","session_id":"S3"}""", out[2].toString())
    }
}
