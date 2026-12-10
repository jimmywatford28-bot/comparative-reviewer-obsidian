# Comparative Editor — Obsidian Plugin

**Comparative Editor — LexReview, with the audio dock from “Audio Transcript Review” built in.**

Everything you had in Comparative Editor is untouched: the same folder convention, the same
`.lexreview` project file, the same green-diff **Replace**, the same
`<chapter>_FINAL.md` live sync (seeded from BASE once, then yours), the same Confirm / Pending workflow, the same
shortcuts. On top of it there is now a waveform + transport panel so you can
**listen to the source audio while you revise** — the whole point of this build.

---

## 1. Install

Copy the **`lex-review-audio`** folder (`manifest.json`, `main.js`, `styles.css`) into:

```text
<your-vault>/
  .obsidian/
    plugins/
      lex-review-audio/
        manifest.json
        main.js
        styles.css
```

Then **Settings → Community plugins → Reload plugins** → toggle **Comparative Editor** on.

> **Renamed.** The plugin is now called **Comparative Editor** in Obsidian (plugin list,
> ribbon tooltip, right-click menu, commands, settings page). The internal id stays
> `lex-review-audio`, so you can simply **replace the three files inside the folder you
> already have** — no new folder, no re-enabling, your settings and `.lexreview` files
> carry over untouched. The folder name is just where Obsidian looks for the files.

> **Turn off the old `LexReview` and `Audio Transcript Review` plugins** before enabling
> this one — two plugins can’t both claim `.lexreview` files. Your `.lexreview`
> projects, decisions and `_FINAL.md` notes open exactly as before; nothing is
> rewritten or lost (the audio fields are simply *added* to the project JSON).

---

## 2. Where the audio goes — the same folder as `base.md`

One new file, everything else unchanged:

```text
Chapters/Ch03_French/
  base.md          ← the translation you review (as before)
  original.md      ← the original source text (as before)
  deepl.md         ← variant (as before — any other .md/.txt)
  claude.md        ← variant
  Ch03_French.mp3  ← NEW: the audio for this chapter
```

Put the audio **in the chapter folder, right next to `base.md`** — wherever that folder
lives in your vault. Any name is fine; the plugin looks in that folder only. The folder is
the one holding the `<chapter>.lexreview` file, so if you keep chapters outside the vault
folder structure (nested folders, a sub-vault), it follows the same folder.

* Any of `mp3, wav, m4a, m4b, ogg, oga, flac, aac, opus, webm, mp4, aiff, wma` works —
  **WAV included**, uppercase extensions too (`RECORDING.WAV`).
* WAV is uncompressed, so it is the worst format for long recordings: the waveform is
  decoded in memory, and decoding is skipped above 240 MB (the player and the seek bar
  still work, just without peaks). One hour of 44.1 kHz stereo 16-bit WAV is ≈ 600 MB —
  convert to mp3/m4a if the chapter is long. Standard PCM WAV (8/16/24-bit) plays fine;
  exotic variants (ADPCM, GSM, µ-law, RF64 beyond 4 GB) may not decode in Electron.
* Which file is used, in order: the one you last picked for this chapter → the name in
  **Settings → Preferred audio file** → one named like the chapter folder → one named
  `base` → the first audio file in the folder.
* More than one audio file? The **⇄** button in the dock lists them.

### No audio in the folder yet? Import it

* **📥** in the dock bar — pick a file from your computer; it is **copied into the chapter
  folder** and loaded immediately.
* **Import audio…** — the same thing, offered right in the empty waveform when a chapter has
  no audio.
* **Drag & drop** — drop an audio file anywhere on the waveform and it is copied in.
* Copies never overwrite: `interview.mp3` again becomes `interview (2).mp3`. Non-audio files
  are refused with a notice, and hostile characters in the filename are replaced.

---

## 2½. Two modes — **Text only** ⇄ **Text + audio**

The button in the header shows the mode you are in:

| Button | Mode | What you get |
| --- | --- | --- |
| 🎧 **Text + audio** | audio shown | header + dock (waveform, transport) + the two panes |
| 📄 **Text only** | audio hidden | header + the two panes only — the whole audio area is gone |

Click it (or press **`A`**) to switch. **Text only removes the audio area completely** —
not just the waveform — so the dock stops taking vertical space and every pixel goes to
the transcript. That is the mode for a small screen, or for the chapters where you are
just editing text.

What still works in Text only:

* **Playback keeps running** if it was playing; a hidden player is still a player.
  The **▶ / ❚❚** button in the editor header still controls it, so you can listen
  without giving up the space.
* `Tab` — brings the audio area back and hands the keys to the player.
* `Space` / arrows do **nothing** to the player now: the keys belong to the editor.
* The choice is a **preference, not content**: it is saved in the plugin settings and
  applies to every chapter you open afterwards (a chapter that remembered “dock open”
  will not undo it). It is also mirrored into each `.lexreview` for completeness.
* On a narrow tab the button shrinks to its icon (🎧 / 📄); the tooltip spells it out.

Settings → Comparative Editor → **Start in Text + audio mode** sets what a fresh install
opens with.

---

## 2¾. Two edit layouts — **Unit editor** ⇄ **Document**

Independent of audio. Works in **Text only** and in **Text + audio**.

| Button | Layout | What you get |
| --- | --- | --- |
| ✎ **Unit editor** | classic | unit textarea on top, Final preview below, cards on the other side |
| 📝 **Document** | document | the Final pane *is* the editor — type in the document itself. Cards stay on the other side and stay interactive |

Click it (or press **`D`**) to switch. Your choice is a **preference**: it is saved in
plugin settings and applies to every chapter afterwards.

What stays the same in Document layout:

* Click a sentence in the Final pane → that unit’s cards come up, same as before.
* **Left-click a later sentence** = **Confirm & Next** (confirms the one you were on).
  **Middle-click** = **Not sure & Next**. Clicking the current sentence just edits it.
* The current unit is still highlighted; confirmed / pending / edited marks still show.
* Load a variant (`1`–`9` / `0`), **Confirm & Next**, **Not sure**, undo, and live-sync
  all still work. A slim toolbar above the document keeps those actions.
* Units stay separate: Enter does not split a sentence into a new paragraph. Type inside
  a unit; click (or ←/→ at the edge) to move to the next one.

Settings → Comparative Editor → **Start in Document layout** sets the default.

---

## 3. The audio dock

Sits between the header and the two panes. The 📄 header button (or the `A` key) hides
it altogether — see §2½. The ▾ chevron in the transport does the same.

**Transport:** play/pause · « » jump · step size (1/2/3/5/10/15/30 s or a custom value
in ms) · elapsed / total / remaining · **play/pause on switch** · loop · speed (0.5×–2×)
· − / + / *all* zoom · taller waveform · audio picker · **pane switch** · collapse.

**Waveform:** drawn from the decoded audio (fully offline), with the played part
tinted, a red playhead, hover marker, a time ruler, and thin **ticks for every unit
timestamp** you set. Click or drag anywhere to scrub — including while it’s playing.
Mouse wheel over it zooms around the pointer.

**Listening while you work:** the player keeps running while you click cards, scroll,
switch units and type in the editor. Play/pause never touches your text. Only a
deliberate pane switch (`Tab` or the waveform) changes playback — see §4.

---

## 4. Active pane — `Tab` / `` ` `` (kept from the audio plugin)

The view has two panes and one of them *owns the keys*: the **audio dock** or the
**text editor**. `Tab` (or `` ` ``) switches between them, exactly as in
Audio Transcript Review — including from inside the textarea, so `Tab` there switches
the pane instead of typing a tab.

While the **editor** owns the keys, the player never sees `Space`, the arrows, `Home`/`End`,
`L` or `−`/`=` — they do what they normally do in text (or nothing at all). Player keys
come back the moment the audio pane is active again.

With **“play/pause on switch”** ticked (the default, same as your old plugin):

* `Tab` → **audio** — plays it if it was paused. If it was already playing, nothing is
  restarted and the position never moves.
* `Tab` → **editor** — pauses it and drops the caret back into the text.

Untick the box (in the dock after *play/pause on switch*, or in settings) and pane
switches never touch playback at all — the pane still moves, the audio just keeps
doing what it was doing.

Two more ways to make a pane active, same rules as the original plugin:

* **Click the waveform** → audio pane, and it starts playing (as before).
* **Click a card, the final document, or the editor** → editor pane; playback is *not*
  interrupted, so you can still listen while you revise.

The dock gets a teal outline while it owns the keys, the editor box gets one when it
does, and the small **🎧 audio / ✎ editor** button in the transport row flips between
them (same as `Tab`).

---

## 5. Per-unit timestamps (⏱) — the revision aid

The audio isn’t timed to the transcript, so the plugin gives you a one-key way to
build that map yourself:

* Put the playhead where a sentence is spoken, then press **`M`** (or click the **⏱**
  chip on that unit) → the chip shows `⏱ 04:12`.
* Click that chip later → the audio jumps straight there. **Alt+click** clears it.
* Marks appear as ticks on the waveform, are stored in the chapter’s `.lexreview`,
  and survive closing Obsidian.
* The **playback position** itself is also remembered per chapter, so reopening a
  chapter resumes where you stopped.

---

## 5½. The progress bar counts **confirmations**, not edits

The bar at the top is the review progress, and it is fed only by **✓ Confirm & Next**
(`Ctrl+Enter` works the same):

| You do this | Bar | Counted as |
| --- | --- | --- |
| press **✓ Confirm & Next** | **fills** by 1 unit | ✓ confirmed |
| press **Not sure · Next** (`Ctrl+Shift+Enter`) | unchanged | ◐ pending |
| type / rewrite in the editor | **unchanged** | *edited* (shown in the status line only) |
| click a unit that is already confirmed | **unchanged** — confirmed stays until **Not sure** | ✓ confirmed |
| press **Not sure · Next** on a confirmed unit | **drops** by 1 | ◐ pending |
| click the bar | unchanged — it only jumps the document to that position | — |

So a chapter where you rewrote every sentence but confirmed nothing reads **0%**, which is
the truth: the work isn’t signed off. The status line next to the bar shows all three
numbers (`✓ Confirmed 2 / 7 (29%) · ◐ 1 pending · 3 edited · at 4`), the tooltip repeats
the rule, and the ◐ chip jumps to the first pending unit.

---

## 6. Keyboard

Everything from Comparative Editor still works — `j`/`k`, `1`–`9`, `0`, `e`, `Ctrl+Z`,
`Ctrl+Enter`, `Ctrl+Shift+Enter`. The new keys below act while focus is anywhere in the
LexReview tab:

Player keys are **only live while the audio pane is active** — that is the rule from
your original plugin, and it is what keeps `Space` a space while you write.

| Key | When | Action |
| --- | --- | --- |
| `Tab` | anywhere in the view, incl. inside the textarea | switch the active pane (audio ⇄ editor) |
| `` ` `` | anywhere except the text box (so you can still type backticks) | same |
| `Space` | **audio pane** — including while the caret is in the text box | play / pause |
| `←` `→` | **audio pane** — including while the caret is in the text box | jump by the step (`Shift` = 5×) |
| `↑` `↓` | **audio pane** | jump ±10 s (`Shift` = ±30 s) |
| `Home` / `End` | **audio pane**, focus outside the text box | start / end |
| `L` | **audio pane**, focus outside the text box | loop |
| `−` / `=` | **audio pane**, focus outside the text box | zoom the waveform out / in |
| `A` | anywhere | switch **Text only** ⇄ **Text + audio** |
| `D` | anywhere | switch **Unit editor** ⇄ **Document** layout |
| `M` | anywhere | timestamp the current unit at the playhead |

With the **editor** pane active, `Space`, the arrows, `Home`/`End`, `L` and the zoom keys
do nothing to the player — `Space` is just a space and the arrows move the caret. To
pause quickly without leaving the text, press `Tab` (or click the ▶ / ❚❚ button in the
editor header, which also hands the keys to the player).

**In the audio pane the arrows scrub, they never walk the caret.** This holds even when
the caret is still sitting in the text box — which is the normal case after `Tab`, since
clicking a dock button does not take focus away from the editor. So `←`/`→`/`↑`/`↓` move
the playhead, `Space` plays or pauses without dropping a stray space into the transcript,
while `Home`, `End`, `L` and `−`/`=` keep their editing meanings inside the text box.

**To go back to writing, just write.** Typing a letter, `Backspace`, `Delete` or `Enter`
inside the text box hands the keys straight back to the editor: the arrows move the
caret again, `Space` is a space again, and `L` is an `L` again. Clicking into the text
box does the same. Nothing to toggle back manually.

---

## 7. Settings added (Settings → Comparative Editor)

| Setting | Default | Meaning |
| --- | --- | --- |
| Preferred audio file | *(auto)* | force a specific filename |
| Skip step (seconds) | `5` | for « » and ← → |
| Default playback speed | `1×` | applied each time a chapter opens |
| Audio dock open by default | on | show the waveform on open |
| Start in Document layout | off | edit in the Final pane (cards stay interactive); switch anytime with **D** |
| Play/pause on switch (audio ⇄ editor) | **on** | `Tab` to the audio = play, `Tab` back to the text = pause |
| Per-unit timestamps (⏱ chips) | on | turn the chips off if you don’t want them |

### Importing

The **📥** button (or a drag & drop onto the waveform) copies the file into the chapter
folder with `vault.createBinary` — nothing leaves your machine, nothing is uploaded, and an
existing file with the same name is never replaced.

---

## 8. `_FINAL.md` is seeded once, then it is yours

The first time you open a chapter, Comparative Editor writes `<chapter>_FINAL.md`
from `base.md` (plus any choices already stored in the `.lexreview`).

After that file exists:

* You can close the comparative view, open `_FINAL.md` as a normal note, read it,
  and edit it.
* Reopening Comparative Editor **loads those edits back into the unit editor**.
  It does **not** replace the note with BASE.
* Live-sync still updates `_FINAL.md` when you edit *inside* Comparative Editor
  (confirm, type, adopt a variant, …).

So BASE is only the starting point. Once `_FINAL.md` is on disk, it is the
working copy.

---

## 9. What changed in the code

* `main.js` is the v1.3.10 LexReview bundle **plus** the audio engine ported from
  *Audio Transcript Review* (waveform decode, transport, zoom/scrub, speed/loop/step),
  re-scoped to the LexReview view and its EN/AR strings.
* Document layout (`D`, or the 📝 header button): the Final pane becomes the
  editor. Each unit is contenteditable; cards stay interactive. Independent of
  Text only / Text + audio.
* Reopening a chapter no longer overwrites an existing `_FINAL.md` with BASE.
  The note is seeded from BASE only when it does not exist yet; later opens
  map `_FINAL.md` back onto units and keep your manual edits.
* The comparison engine, alignment, diff/Replace, and the
  `.lexreview` format are otherwise untouched. The project JSON gains optional
  `audioPath`, `audioMarks`, `audioTime`, `audioOpen`, `audioBig` keys — older
  projects load fine, and older builds of LexReview ignore the extra keys.
* `styles.css` gains a scoped `lr-audio*` section (light + dark).
* The AR/EN button now also sets the real `dir` attribute on the view root (the CSS
  already mirrored the layout, but the progress-bar click mapping and native controls
  read `dir`, so in Arabic they were still using the LTR maths).
* The build was smoke-tested head-lessly (jsdom + a stubbed Obsidian API and a fake
  audio element) covering the transport, every shortcut, timestamps, persistence
  across reopening, per-chapter isolation, the no-audio folder and the untouched
  LexReview core (variant load → confirm → `_FINAL.md` sync).
