package app.pager.android

import androidx.core.net.toUri
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Row
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Calling someone from a one-to-one chat: an ordinary phone call through the dialler. A bridge carries messages, not calls, so Pager cannot place a
 * WhatsApp, Signal or Messenger call, and the entries that only opened those apps are gone.
 */
object CallOut {
    class Option(val id: String, val label: String, val intent: () -> Intent)

    /** A bridge puts a person's number in the id it gives them: @whatsapp_15551234567:server. (Signal and others use ids with no number.) */
    private val ghostNumber = Regex("^@(?:whatsapp|gmessages|gvoice|googlevoice|sms)_\\+?(\\d{7,15})(?::|$)")

    /** "+1 (555) 123-4567" -> "+15551234567". Without a country code and shorter than 11 digits it stays as written (a dialler can use it, WhatsApp and Signal cannot). */
    fun normalize(raw: String): String {
        val digits = raw.filter { it.isDigit() }
        if (digits.length < 7 || digits.length > 15) return ""
        return if (raw.trim().startsWith("+") || digits.length >= 11) "+$digits" else digits
    }

    private fun others(c: ChatState, me: String) = (c.heroes + c.joined).distinct().filter { it != me }

    /** The other person's number(s) in a one-to-one chat: from their bridge id; else the chat's name when it is a bare number; else every number the contacts list for that name (a contact can have two). */
    fun numbersFor(c: ChatState, me: String, contacts: List<Pair<String, String>>): List<String> {
        for (u in others(c, me)) ghostNumber.find(u)?.let { return listOf("+" + it.groupValues[1]) }
        val name = Names.stripTag(c.name).trim()
        if (Names.isPhone(name)) return listOf(normalize(name)).filter { it.isNotEmpty() }
        val seen = HashSet<String>(); val out = ArrayList<String>()
        for ((num, n) in contacts) {
            if (!n.trim().equals(name, ignoreCase = true)) continue
            val v = normalize(num); val key = v.filter { it.isDigit() }.takeLast(10)
            if (v.isNotEmpty() && seen.add(key)) out.add(v)
        }
        return out
    }

    /** One phone call for each number known; none for groups and Matrix chats. */
    fun options(c: ChatState, me: String, contacts: List<Pair<String, String>>): List<Option> {
        if (c.isGroup || c.network == "matrix") return emptyList()
        return numbersFor(c, me, contacts).map { n -> Option("phone-$n", "Call $n") { Intent(Intent.ACTION_DIAL, "tel:$n".toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) } }
    }

    /** One list for a person who has several chats (a merged page): what each of them offers, without repeats. */
    fun optionsFor(chats: List<ChatState>, me: String, contacts: List<Pair<String, String>>): List<Option> {
        val seen = HashSet<String>()
        return chats.flatMap { options(it, me, contacts) }.filter { seen.add(it.id) }
    }

    fun launch(context: Context, o: Option) { runCatching { context.startActivity(o.intent()) } }
}

/** The phone icon in a one-to-one chat's top bar; nothing when there is no way to call this person. Merged pages offer what all of their chats offer. */
@Composable
fun CallButton(chats: List<ChatState>, me: String) {
    val context = LocalContext.current
    val bookVersion by Names.version.collectAsState()
    val ids = chats.map { it.id }
    // The contacts as they are now (not as they were when this page first drew), plus any the phone lists under the chat's name that have not been read in yet.
    var fromPhone by remember(ids) { mutableStateOf(emptyList<Pair<String, String>>()) }
    LaunchedEffect(ids, bookVersion) { fromPhone = withContext(Dispatchers.IO) { chats.flatMap { c -> Names.numbersForName(context, Names.stripTag(c.name)).map { it to Names.stripTag(c.name) } } } }
    val contacts = remember(ids, bookVersion, fromPhone) { Names.ownContacts() + fromPhone }
    val all = remember(chats, contacts) { CallOut.optionsFor(chats, me, contacts) }
    if (all.isEmpty()) return
    var open by remember { mutableStateOf(false) }
    Row {
        IconBtn(Icons.Rounded.Call, "Call", { if (all.size == 1) CallOut.launch(context, all[0]) else open = true })
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            all.forEach { o -> DropdownMenuItem(text = { Text(o.label) }, onClick = { open = false; CallOut.launch(context, o) }) }
        }
    }
}
