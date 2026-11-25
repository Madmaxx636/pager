package app.pager.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.EOFException
import java.io.IOException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException

class NetErrorsTest {
    @Test fun losingTheConnectionIsNotAProblem() {
        assertTrue(NetErrors.isNoConnection(UnknownHostException("Unable to resolve host \"pager.example\": No address associated with hostname")))
        assertTrue(NetErrors.isNoConnection(SocketTimeoutException("failed to connect to pager.example/203.0.113.7 (port 443) after 30000ms")))
        assertTrue(NetErrors.isNoConnection(ConnectException("Failed to connect to pager.example")))
        assertTrue(NetErrors.isNoConnection(SocketException("Software caused connection abort")))
        assertTrue(NetErrors.isNoConnection(EOFException()))
        assertTrue(NetErrors.isNoConnection(SSLException("Connection closed by peer")))
        assertTrue(NetErrors.isNoConnection(IOException("unexpected end of stream on https://pager.example/...")))
        assertTrue(NetErrors.isNoConnection(IOException("stream was reset: CANCEL")))
        assertTrue(NetErrors.isNoConnection(RuntimeException("wrapped", UnknownHostException("x"))))      // a blip wrapped in something else is still a blip
    }

    @Test fun realProblemsAreStillProblems() {
        assertFalse(NetErrors.isNoConnection(IllegalStateException("something is wrong")))
        assertFalse(NetErrors.isNoConnection(kotlinx.serialization.SerializationException("bad json")))
        assertFalse(NetErrors.isNoConnection(IOException("No space left on device")))
        assertFalse(NetErrors.isNoConnection(NullPointerException()))
    }

    @Test fun aCertificateThatDoesNotCheckOutIsAProblemNotABlip() {
        assertFalse(NetErrors.isNoConnection(SSLHandshakeException("Chain validation failed").apply { initCause(CertificateException("NotAfter: expired")) }))
        assertFalse(NetErrors.isNoConnection(javax.net.ssl.SSLPeerUnverifiedException("Hostname pager.example not verified")))
        assertFalse(NetErrors.isNoConnection(IOException("failed", SSLHandshakeException("x").apply { initCause(CertificateException("untrusted")) })))
    }
}
