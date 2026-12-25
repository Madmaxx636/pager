package app.pager.android

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/** The date picker answers with midnight UTC of the picked day; this is the start of that same day where the phone is. */
fun dayStartFromPicker(utcMillis: Long, zone: ZoneId = ZoneId.systemDefault()): Long =
    Instant.ofEpochMilli(utcMillis).atZone(ZoneOffset.UTC).toLocalDate().atStartOfDay(zone).toInstant().toEpochMilli()

/** The saved replies as a list: "|" or new lines between them, empties and repeats dropped. */
fun savedReplies(value: String): List<String> = value.split('|', '\n').map { it.trim() }.filter { it.isNotEmpty() }.distinct()

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun JumpDateDialog(onPick: (Long) -> Unit, onDismiss: () -> Unit) {
    val state = rememberDatePickerState()
    DatePickerDialog(
        onDismissRequest = onDismiss,
        confirmButton = { TextButton(enabled = state.selectedDateMillis != null, onClick = { state.selectedDateMillis?.let { onPick(dayStartFromPicker(it)) } }) { Text("Jump") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    ) { DatePicker(state, showModeToggle = true) }
}

/** Your own ready-made answers: tap one to put it in the message box, or edit the list (one per line). */
@Composable
fun SavedRepliesDialog(value: String, onPick: (String) -> Unit, onSave: (String) -> Unit, onDismiss: () -> Unit) {
    var edit by remember { mutableStateOf<String?>(null) }
    val list = savedReplies(value)
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Saved replies") },
        text = {
            val typed = edit
            if (typed != null) OutlinedTextField(typed, { edit = it }, Modifier.fillMaxWidth(), label = { Text("One reply per line") }, minLines = 5, maxLines = 10)
            else Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                if (list.isEmpty()) Text("No saved replies yet.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                list.forEach { r -> TextButton(onClick = { onPick(r) }, modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp)) { Text(r, Modifier.fillMaxWidth()) } }
            }
        },
        confirmButton = {
            if (edit != null) TextButton(onClick = { onSave(savedReplies(edit.orEmpty()).joinToString("|")); edit = null }) { Text("Save") }
            else TextButton(onClick = { edit = list.joinToString("\n") }) { Text("Edit list") }
        },
        dismissButton = { TextButton(onClick = { if (edit != null) edit = null else onDismiss() }) { Text(if (edit != null) "Cancel" else "Close") } },
    )
}
