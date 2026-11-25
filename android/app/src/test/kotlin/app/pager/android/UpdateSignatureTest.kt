package app.pager.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.security.KeyPairGenerator
import java.security.Signature

/**
 * The phone only trusts update information that carries the project's release-key signature (the published apps are signed with the public Android debug key, so Android's own
 * "same key" check keeps nobody out). These tests use the real published information of version 0.6.33 with its real signature, so the key and the format are the ones in use,
 * and a freshly made key for everything that must be refused.
 */
class UpdateSignatureTest {
    private fun fixture(name: String) = javaClass.classLoader!!.getResourceAsStream("update-0.6.33/$name")!!.readBytes()
    private val manifest get() = fixture("latest.json")
    private val signature get() = fixture("latest.json.sig")
    private val abis = listOf("arm64-v8a")

    /** A key made just for the test, and a way to sign with it (the JDK has Ed25519 since 15). */
    private class TestKey {
        private val pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val publicRaw: ByteArray = pair.public.encoded.takeLast(32).toByteArray()      // (the last 32 bytes of the standard encoding are the raw key)
        fun sign(data: ByteArray): ByteArray = Signature.getInstance("Ed25519").apply { initSign(pair.private); update(data) }.sign()
    }

    @Test fun theKeyInTheAppIsTheDesktopAppsReleaseKey() {
        val pem = File("../../desktop/update-pubkey.pem")
        assumeTrue("run from the repository", pem.exists())
        val der = java.util.Base64.getDecoder().decode(pem.readLines().filterNot { it.startsWith("-----") }.joinToString(""))
        val raw = der.takeLast(32).toByteArray()
        assertEquals(Updater.RELEASE_KEY_HEX, raw.joinToString("") { "%02x".format(it) })
    }

    @Test fun thePublishedInformationOfARealReleaseIsAccepted() {
        assertTrue(Updater.verifyManifest(manifest, signature))
    }

    @Test fun aChangedManifestIsRefused() {
        val changed = manifest.copyOf().also { it[it.size / 2] = (it[it.size / 2] + 1).toByte() }
        assertFalse(Updater.verifyManifest(changed, signature))
        assertFalse(Updater.verifyManifest(manifest + " ".toByteArray(), signature))      // even a trailing space
        assertFalse(Updater.verifyManifest(manifest.copyOf(manifest.size - 1), signature))
    }

    @Test fun aChangedOrBrokenSignatureIsRefused() {
        for (i in listOf(0, 31, 32, 63)) assertFalse("byte $i", Updater.verifyManifest(manifest, signature.copyOf().also { it[i] = (it[i].toInt() xor 1).toByte() }))
        assertFalse(Updater.verifyManifest(manifest, signature.copyOf(63)))
        assertFalse(Updater.verifyManifest(manifest, signature + byteArrayOf(0)))
        assertFalse(Updater.verifyManifest(manifest, ByteArray(0)))
        assertFalse(Updater.verifyManifest(manifest, ByteArray(64)))
        assertFalse(Updater.verifyManifest(manifest, ByteArray(64) { 0xff.toByte() }))
    }

    @Test fun aSignatureMadeWithAnotherKeyIsRefused() {
        val other = TestKey()
        assertFalse(Updater.verifyManifest(manifest, other.sign(manifest)))                  // a valid signature, but not the release key's
        assertTrue(Updater.verifyManifest(manifest, other.sign(manifest), other.publicRaw))   // (and the test key does work, so the refusal above means something)
    }

    @Test fun aWrongSizedKeyIsNeverTrusted() {
        assertFalse(Updater.verifyManifest(manifest, signature, ByteArray(31)))
        assertFalse(Updater.verifyManifest(manifest, signature, ByteArray(0)))
    }

    // ---- reading one place (GitHub, or your server) ------------------------------------------------------------------------------------

    private val base = "https://pager.example/updates/"
    private fun place(vararg files: Pair<String, ByteArray>): (String) -> ByteArray? = { url -> files.toMap()[url.removePrefix(base)] }

    @Test fun signedInformationFromARealReleaseIsOffered() {
        val s = Updater.readSource(base, "https://pager.example", abis, place("latest.json" to manifest, "latest.json.sig" to signature))
        s as Updater.Source.Offer
        assertEquals("0.6.31", s.info.version)                       // (the phone's own entry: it was not part of the 0.6.33 release)
        assertEquals(base + "pager-android-0.6.31.apk", s.info.url)
    }

    @Test fun informationWithoutASignatureIsNotUsed() {
        assertEquals(Updater.Source.Unsigned, Updater.readSource(base, "s", abis, place("latest.json" to manifest)))
    }

    @Test fun informationSignedWithAnotherKeyIsNotUsedEvenWhenItLooksRight() {
        val other = TestKey()
        val forged = String(manifest).replace("pager-android-0.6.31.apk", "evil.apk").toByteArray()      // an attacker's version of the file, signed with the attacker's key
        assertEquals(Updater.Source.Unsigned, Updater.readSource(base, "s", abis, place("latest.json" to forged, "latest.json.sig" to other.sign(forged))))
    }

    @Test fun informationChangedAfterSigningIsNotUsed() {
        val forged = String(manifest).replace("pager-android-0.6.31.apk", "evil.apk").toByteArray()
        assertEquals(Updater.Source.Unsigned, Updater.readSource(base, "s", abis, place("latest.json" to forged, "latest.json.sig" to signature)))
    }

    @Test fun aPlaceWithNothingIsJustEmpty() {
        assertEquals(Updater.Source.Empty, Updater.readSource(base, "s", abis, place()))
    }

    @Test fun anOfferCarriesTheChecksumFromTheSignedInformation() {
        val other = TestKey()
        val own = """{"android":{"version":"9.9.9","code":9009009,"file":"pager-android-9.9.9.apk","sha256":"${"ab".repeat(32)}","notes":"x"}}""".toByteArray()
        val s = Updater.readSource(base, "s", abis, place("latest.json" to own, "latest.json.sig" to other.sign(own)), other.publicRaw) as Updater.Source.Offer
        assertEquals("ab".repeat(32), s.info.sha256)
        assertArrayEquals("https://pager.example/updates/pager-android-9.9.9.apk".toByteArray(), s.info.url.toByteArray())
    }
}
