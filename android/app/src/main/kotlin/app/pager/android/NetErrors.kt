package app.pager.android

/**
 * Whether an exception only means "the phone could not reach the server just now" (no signal, Wi-Fi changing, the home router restarting, DNS failing for a minute) and not that something
 * is wrong. Those are noted in the activity trail, not filed as problems: 119 of them in a phone's problem list (the router restarts every morning at 05:00) hid the one real error.
 * A certificate that does not check out is a real problem, not a blip.
 */
object NetErrors {
    private val dropped = Regex("abort|closed|reset|time(d)? ?out|unexpected end|stream was reset|broken pipe|canceled|cancelled|connection|no route|network is unreachable|software caused|read error|eof", RegexOption.IGNORE_CASE)

    fun isNoConnection(e: Throwable): Boolean {
        var t: Throwable? = e
        var depth = 0
        while (t != null && depth++ < 5) {
            if (t is java.security.cert.CertificateException || t is javax.net.ssl.SSLPeerUnverifiedException || t is javax.net.ssl.SSLHandshakeException && t.cause is java.security.cert.CertificateException) return false
            t = t.cause
        }
        t = e; depth = 0
        while (t != null && depth++ < 5) {
            when (t) {
                is java.net.UnknownHostException, is java.net.SocketTimeoutException, is java.net.ConnectException, is java.net.NoRouteToHostException, is java.net.SocketException,
                is java.io.EOFException, is java.io.InterruptedIOException -> return true
                is javax.net.ssl.SSLException -> if (dropped.containsMatchIn(t.message.orEmpty())) return true
                is java.io.IOException -> if (dropped.containsMatchIn(t.message.orEmpty())) return true
            }
            t = t.cause
        }
        return false
    }
}
