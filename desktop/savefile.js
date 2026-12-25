// Saving a chat's photo or video into the folder the user picked. The name comes from chat names and message text, which other people write, so it is cut down to a plain file name.
const fs = require("fs");
const path = require("path");

function safeName(name) {
  const clean = String(name).replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  const ext = path.extname(clean).slice(0, 12);
  const base = clean.slice(0, clean.length - path.extname(clean).length).slice(0, 120) || "file";
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base) ? `_${base}${ext}` : base + ext;
}
const MEDIA = /^\.(jpe?g|png|gif|webp|heic|heif|avif|bmp|mp4|m4v|webm|mov|3gp|mkv|avi)$/i;
/** Writes [bytes] under [dir] without ever replacing a file: a name already taken gets " (2)", " (3)", and so on. */
async function saveInto(dir, name, bytes) {
  if (!MEDIA.test(path.extname(safeName(name)))) throw new Error("not a picture or video file");
  const file = safeName(name), ext = path.extname(file), base = file.slice(0, file.length - ext.length);
  for (let i = 1; i < 100; i++) {
    const full = path.join(dir, i === 1 ? file : `${base} (${i})${ext}`);
    try { await fs.promises.writeFile(full, bytes, { flag: "wx" }); return full; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  throw new Error("too many files with that name");
}
module.exports = { safeName, saveInto };
