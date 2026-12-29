# TOMLIN OS

A private desktop in your browser that you host yourself. Put it on your own web hosting and you get a desktop with
windows, a file explorer, notes, documents, a spreadsheet, 2D CAD, a photo editor, mail, a calendar that can follow your Google or
Outlook calendars, contacts, chat between the accounts on your server, a book reader, and an AI
that can run entirely on your own device. Your files live on your server, not someone else's cloud. To upload files, drag them onto the
desktop: they are saved on your server.

**No git needed:** download the release zip, upload it to your web hosting and follow four short steps. See
[Install](#install-download-the-zip-upload-done).

## Screenshots

| | |
|---|---|
| **Write**: documents, opens and saves Word files<br>![Write](docs/screenshots/write.png) | **Spreadsheet**: formulas, formats, charts<br>![Spreadsheet](docs/screenshots/spreadsheet.png) |
| **CAD Draft**: 2D drawing with layers, opens and saves DXF and DWG<br>![CAD Draft](docs/screenshots/cad-draft.png) | **Photo Editor**: layers, selections, retouching, ten filters with a live preview<br>![Photo Editor](docs/screenshots/photo-editor.png) |
| **Light Code**: code with syntax colouring<br>![Light Code](docs/screenshots/notepad-pro.png) | **Light Notes**<br>![Light Notes](docs/screenshots/quick-notes.png) |
| **File Explorer**<br>![File Explorer](docs/screenshots/file-explorer.png) | **Calendar**: .ics files, Google and Outlook calendars by link, public holidays<br>![Calendar](docs/screenshots/calendar.png) |
| **Contacts**: groups, favourites, search over every field, standard .vcf<br>![Contacts](docs/screenshots/contacts.png) | **My Projects**<br>![My Projects](docs/screenshots/my-projects.png) |
| **Panel**: today's events, focus projects, scratch pad<br>![Panel](docs/screenshots/panel.png) | **Mail**: your own mailbox over IMAP and SMTP<br>![Mail](docs/screenshots/mail.png) |
| **Chat**: between the accounts on your server<br>![Chat](docs/screenshots/chat.png) | **Reader**: Sherlock Holmes and the Gutenberg library<br>![Reader](docs/screenshots/reader.png) |
| **Calculator**: with a sheet of cells and × + − ÷ in the = column<br>![Calculator](docs/screenshots/calculator.png) | **Terminal**<br>![Terminal](docs/screenshots/terminal.png) |
| **Settings**<br>![Settings](docs/screenshots/settings.png) | |

## AI from any browser, with nothing to install

Put TOMLIN OS on your web hosting (in the cloud) and open your private desktop from any web browser. The AI comes with
it: there is nothing to install on the computer you sit at. The **Assistant** helps with tasks across the apps. It makes
and saves files and folders, edits text in Light Notes, Write and the Spreadsheet, draws parts in CAD Draft, draws in the
Photo Editor, and writes code in Light Code, up to small games in one web page. It asks on a card before each change.
Each question tells it which files are open in their apps, the one in front first, so it works on what you are looking
at; a window it opens that the Assistant would cover is put side by side with it.

![Assistant](docs/screenshots/assistant.png)

Where the AI runs, by choice:

- **In your browser**, on your own graphics chip (WebGPU): Qwen 3.5 4B (the default on a computer), Qwen 3.5 0.8B or
  Gemma 2 2B. Nothing you type leaves your device.
- **Claude or OpenRouter**, with your own key and a monthly spending cap.
- **A Local runner**: llama-server (or Tomlin) for bigger models such as Qwen4 35B-A3B. Your TOMLIN OS server sends
  it the questions, so it must be on the same computer or home network as the server: it suits a TOMLIN OS you host at
  home. A TOMLIN OS on web hosting cannot reach a PC in your home.

**Find AI models** (Settings › AI) recommends models for the computer you are on, lists the most popular and those
made to use tools, and puts Qwen4, Qwen3.6 and LFM2.5 from the tests below at the top for a Local runner. **Pin**
the AI you prefer (on the Assistant's toolbar) and it is chosen first on every computer you sign in from; a smaller
computer that cannot run it uses another for that visit and keeps your pin.

### Speed on a processor only

Measured on 28 and 29 Dec 2026 with the Local runner on the processor alone, on an HP Z240 workstation: Xeon E3-1240 v6
(4 cores, 8 threads, 3.7 GHz), 32 GB DDR4-2400 at the time, models read from a hard disk, Windows 11 Pro, llama.cpp
llama-server b12977 with 6 threads and a 16k context. The PC's graphics card then (a Quadro P2000) was not used. Each
speed is all the tokens over all the time, across the 8 test tasks, taking each task's latest run.

![AI speed on the processor only](docs/ai-speed.svg)

| Model | Writing, tokens/s | Reading, tokens/s | Tasks passed (of 8), first try | After re-running the failed ones |
|---|---|---|---|---|
| Qwen4 35B-A3B UD-Q2_K_XL | 5.5 | 22.6 | 5 | 8 (one task took four tries) |
| Qwen3.6 35B-A3B UD-Q3_K_XL | 4.4 | 24.5 | 5 | 8 |
| LFM2.5 24B-A2B Q4_K_M | 6.9 | 36.8 | 4 | not re-run |
| Qwen3-Coder 30B-A3B UD-Q4_K_XL | 1.8 | 12.6 | 4 | not re-run; 6 in a second run with the open files named |

The tasks were making and copying files, three CAD Draft and Photo Editor drawings, and one job each in Write, the
Spreadsheet and the Photo Editor. On this PC a task took from 18 seconds to about 15 minutes. Speeds vary from run to
run: a later run of the same 8 tasks with Qwen4, straight after a larger model had filled the computer's memory, wrote
at 2.3 tokens a second. Qwen4 also wrote a small one-button game in one web page, from one sentence, in 18 minutes on
this PC.

### Speed with a graphics card

Measured on 29 Dec 2026 on the same PC, now with an NVIDIA RTX 3060 (12 GB) and 48 GB of DDR4-2400, llama.cpp
llama-server b13791 (Vulkan build), 6 threads and a 16k context. This was one plain request, not the 8 test tasks: a
1,695-token question (part of this README to summarise) and an answer of about 300 tokens.

| Qwen4 35B-A3B UD-Q2_K_XL with the RTX 3060 | Writing, tokens/s | Reading, tokens/s |
|---|---|---|
| First time this request ran, part of the model still on the hard disk | 7.4 | 11.0 |
| Same request again, model loaded | 7.5 | 223 |

The model (27.7 GB) is larger than the card's 12 GB, so llama-server keeps what fits on the card and the rest in the
computer's memory. Do not ask it to put every layer on the card (`-ngl 99`): that runs out of card memory. Against
the processor-only figures above, reading was about ten times faster and writing about a third faster, as much of the
model stays in memory. The test tasks were not run on the card.

## What's in it

- **Files and documents:** Explorer, Light Notes and Light Code, an editor with syntax highlighting, a spreadsheet,
  photos and a photo editor with layers (a light GIMP: selections, retouching, levels and curves, text layers, ten
  filters such as Gaussian blur, unsharp mask, high pass, noise and vignette with a live preview, OpenRaster .ora files),
  a PDF viewer, a media player, archives (zip), and a recycle bin.
- **Write:** a document writer that opens and saves Word documents (.docx), Markdown and plain text, and opens
  WordPad (.rtf) and LibreOffice (.odt) files: fonts, styles, lists, tables, pictures, pages with margins, a header
  and footer, footnotes and a contents page, find and replace, letters from Contacts or a spreadsheet, templates,
  printing and PDF. A Word file from elsewhere keeps the parts Write cannot show when it is saved.
- **CAD Draft:** 2D drawing for parts and plans: lines, arcs, circles, polylines, text and dimensions; trim, fillet,
  chamfer, offset and arrays; snaps and a command line for typed points; layers in the Layer menu (show, hide, lock,
  colour, line type); DXF and DWG in and out, SVG out and printing. Two sets of toolbar pictures, Workshop (the
  default) and Standard, in View › Icon style.
- **Calendar:** month view with events that repeat; import and export .ics files; add a Google, Outlook or Apple
  calendar by its iCal link (read only, refreshed on a schedule); public holidays for Australia (each state) and the UK,
  and school holidays for each Australian state, chosen by country and region.
- **Contacts:** a menu bar and toolbar, groups (Family, Friends, Work and your own), favourites, a one-line description
  and a job title on each card, filter buttons, search over every field (phone numbers however they are spaced), sort by
  first name, last name or company. Kept as a standard .vcf file that phones and Outlook can read.
- **Everyday tools:** Mail (IMAP/SMTP, from your server), My Projects (your projects and sites, with
  one-click reminders into the calendar: repeat daily, run for a number of days, appointments), Calculator (with a sheet
  of cells: press × + − or ÷ in an = cell, then click the cells it works on), Terminal, Task Manager, Shortcuts, and a
  Panel with today's events, your starred projects and a scratch pad.
- **Chat:** between the accounts on your own server, sealed in the browser (end to end when everyone in the
  conversation has file encryption on; what that does and does not cover is under Security), with safety codes to check
  keys. You can
  delete your own messages (for everyone); the owner can clear General and choose, in Settings, whether messages vanish
  after 3, 7 or 30 days. Each person can also have their AI chats cleared after 3, 7 or 30 days.
- **AI:** the Assistant and Chat › Agents, with the models listed under
  [AI from any browser](#ai-from-any-browser-with-nothing-to-install). Chat › Agents also does Summarise, Rewrite and
  Ask about a file.
  - **Changes:** it uses tools on your files and apps and asks on a card before each change, unless you turn on
    Auto-approve in Settings › AI.
  - **Saving:** what it changes stays unsaved until you save it or let it (a card, or Allow auto-save). Before its first
    save to a file, the original is kept beside it as a `.bak`.
  - **Privacy:** with the built-in models nothing you type leaves your device. With Claude or OpenRouter, what it reads
    is sent to them, and each person's own key has a monthly spending cap.
  - **Model files:** the built-in models are pinned to fixed versions. A copy saved on your server is checked (SHA-256,
    a fingerprint of the file) as it is saved, and the model's program is checked in the browser before it runs. A
    browser fetching a model straight from Hugging Face asks for the pinned version but does not check its fingerprint.
  - **If a pinned version disappears:** a model already saved on your server keeps working; otherwise Find AI models
    looks on Hugging Face for another one to use.
- **Reader:** Sherlock Holmes built in; signed-in people also get the Project Gutenberg library (60,000-odd free
  books, searched on your server) and can save books to their own files.
- **Games and toys:** a RISC-V Studio with its own RV32I processor and example games.

## Security, in short

- Accounts with Argon2 password hashing, brakes on password guessing, two-step sign-in (authenticator app) with
  recovery codes, and a screen lock with a PIN. While locked, the server refuses that session your files. The lock
  covers your windows rather than closing them, so someone with the browser's developer tools (its built-in inspection
  panel) could still read what was on screen: sign out if you leave a computer with someone you do not trust.
- **Optional file encryption, in the browser** (My account > Encryption > Encrypt my files): every file is sealed
  with AES-256-GCM using a key that the server only ever holds wrapped by your password (PBKDF2-SHA256, 600,000
  rounds) and by a recovery key that never leaves your browser. With encryption on, the stored files cannot be read
  by the desktop's owner account or by anyone who copies the data folder. The server still sees how many stored records
  you have, their sizes and when they changed, and, for chat, who talks to whom and when. Lose both the password and the
  recovery key and the files cannot be recovered. This protects data at rest: whoever controls the server could change its
  code to capture a password as it is typed, so run TOMLIN OS on a server you control or trust. It also does not notice
  an older copy of your files put back on the server (from a backup, say): they open as they were then, with no warning.
  Nobody can read them or make up new ones that way.
- Chat is end to end only when everyone in a conversation has file encryption on (the app says which). Mail
  passwords and the chat key are stored as plain files unless file encryption is on. The owner account can reset
  other people's passwords, which opens their files unless those files are encrypted. A reset does not open encrypted
  files, and the new password alone cannot turn their encryption off or replace their keys: the person's recovery key is
  needed first. So a reset can cost the person their encrypted files: without their recovery key, they may never open
  them again.
- What chat's encryption does not do, so you can judge it: a direct chat's key is worked out from the two people's
  long-term keys (ECDH P-256) and does not change from message to message, so someone who later gets one of those keys
  can open the earlier messages still kept. General has one key shared by everyone in it: a person added later is given
  that key and can read the General messages still kept from before they joined, and switching an account off stops it
  reaching the server but does not take back the key its browser already has (Clear General removes the messages; the
  key stays). The server checks who sends each message; the encryption alone does not prove the sender to someone who
  holds the same key. It suits a family or a small team on a server they trust; it is not a replacement for a
  messenger like Signal where the server itself must not be trusted.
- Anyone not signed in sees only a book reader (Sherlock Holmes) with a small Log in link, and the screensaver shows
  the same; the owner can choose the plain sign-in instead. Every page asks search engines not to list it.
- The first visit to a new install asks for a set-up code read from the server's own files, so a stranger who finds
  a fresh site first cannot make themselves its owner.
- The real PHP code and all data sit outside the web root; strict security headers (Content Security Policy with
  Trusted Types, HSTS) are sent on every page. Adding a person, switching an account off or on, setting someone's
  password, turning off their two-step, deleting a store app from the server, installing or going back from a System
  update, starting to save or removing a model on the server, and changing how long everyone's chat messages are kept
  all ask for the owner's own password first.

No software is perfectly secure. Keep your host's PHP up to date, use HTTPS, and keep backups. If you use cPanel, you can
use its built-in tool to password protect that root folder for additional security. 

## Install: download the zip, upload, done

**You do not need git, Node.js or a command line.** The release zip is the complete, ready-to-run desktop: nothing
to build, no database to create.

**[Download the latest release zip](https://github.com/Matthew4509/tomlinos/releases/latest)** (the file named
`tomlinos-<version>.zip`). Do not use the green **Code > Download ZIP** button: that is the source code, which has to
be built first (see Build from source, below).

### What your hosting needs

Ordinary shared web hosting ("LAMP" hosting) is enough:

- **Apache or LiteSpeed** web server (TOMLIN OS's security settings are in `.htaccess` files, which these read). Hosts
  that run nginx only will not apply them.
- **PHP 8.2 or newer**, kept up to date (at least 8.2.35, 8.3.36, 8.4.27 or 8.5.12: these fix two critical security
  bugs in PHP itself; `server-check.php` says if yours is older), with Argon2 password hashing. Mail, video titles, the Reader's library and Claude also need
  the `openssl` extension; Claude and saving AI models to the server need `curl`.
- **HTTPS** on your domain (most hosts give a free certificate).
- A folder **above** your web root that you can upload to, so your files and accounts live outside the part of
  the server the web can reach.
- No MySQL or other database: TOMLIN OS keeps everything in files.

Hosting control panels this suits: **cPanel** (the one we test on), **DirectAdmin** and **Plesk**, which between them
run most budget shared hosting. A VPS with Apache and PHP works too. Panels built on nginx only (CloudPanel, for
example) do not read `.htaccess`, so they are not suitable.

### Steps (cPanel)

1. In cPanel File Manager, open your **home** folder (the one that contains `public_html`), upload the zip there and
   Extract. It adds files to `public_html/` and a new `tomlinos/` folder beside it.
2. Optional: in cPanel > Terminal run `php tomlinos/tools/server-check.php`. It names anything missing.
3. Copy `tomlinos/config.example.php` to `tomlinos/config.php`, open it, and set `'allow_remote' => true`. Only do this
   with HTTPS working on your domain.
4. Visit your site. The first visit sets up the **owner** account and asks for a set-up code: open
   `tomlinos/data/accounts/SETUP-CODE.txt` in File Manager. The file is deleted once you are set up.

That's it. To update later, extract the new zip the same way: your files, accounts and `config.php` are never in the
zip, so they are kept.

**Other panels:** the zip expects your web root to be called `public_html` with a folder above it. On
**DirectAdmin**, extract it in `domains/<your domain>/`. Where the web root has another name (Plesk's `httpdocs`,
for example), extract the zip in the folder above it, move everything from the new `public_html/` into your web
root, and leave `tomlinos/` where it is, beside the web root. Then follow steps 2 to 4.

`INSTALL.txt` in the zip has the full notes (updating, AI models, a forgotten owner password). Do not put the site
behind a proxy or "Flexible SSL" CDN: the server must see each visitor's real address and a real HTTPS connection.

### Backups and restoring

Everything that is yours is in `tomlinos/data/` (files, accounts, chat) and `tomlinos/config.php`. Saved AI models
(`tomlinos/models/`) can be fetched again, so they need no backup. Back up those two with cPanel's Backup, or File
Manager > Compress. To restore, put them back where they were, then run `php tomlinos/tools/store-check.php` in cPanel >
Terminal: it says whether each person's files hang together. With `--repair` it also finishes a save that was cut
off and corrects the totals; it never deletes a file. Encrypted files open again only with the password or recovery
key that opened them before.

The list of accounts, `tomlinos/data/accounts/users.json`, has a copy beside it (`users.last-good.json`) made at
every change. If the list is found cut short or damaged, the copy is put back by itself and the damaged one is kept
as `users.damaged-<number>.json`. If both are damaged, nobody can sign in, and the desktop says so when it starts:
put back `users.json` from a backup.

System update keeps the version from before the last update: Application manager > Updates > Go back, or, if the
desktop will not open, `php tomlinos/tools/rollback-update.php` in cPanel > Terminal.

### Logs and old server files

PHP's error log is kept in `tomlinos/data/logs/`, one file a day (`php-errors-YYYY-MM-DD.log`), not in the web root.
Once a day the server clears what it wrote for itself: error logs older than 7 days (one a week is kept for 4 more
weeks), AI cost day logs older than last month, AI cost books older than 13 months, all but the newest 3 copies of any
damaged file it set aside, and the `error_log` files cPanel's PHP left in `public_html/` and `public_html/api/`.
People's own files are never touched.

## Build from source

Needs Node.js 22.13 or newer. PHP 8.2+ is needed for the server and its tests.

On Windows, run `git config --global core.longpaths true` before cloning: some file paths in the bundled Claude
library (`server/vendor/`) are longer than Windows allows by default, and the clone stops partway without it.

```
npm install
npm run build      # the page into out/
npm run package    # the release zip into dist/ (from a clean tree only; add -- --allow-dirty for a local look)
npm test           # unit and server tests (set PHP_BIN to your php if it is not on the PATH)
REQUIRE_PHP=1 npm test   # before a release: fails instead of skipping the server tests when PHP is not found
npm run check      # type check
```

To run it locally: `php -d display_errors=0 -S 127.0.0.1:3042 -t out server/dev-router.php` from this folder, then open
http://127.0.0.1:3042. Data goes to `../desktop-data` unless `DESKTOP_DATA_DIR` says otherwise.

## Licence

TOMLIN OS is free for **noncommercial** use under the [PolyForm Noncommercial License 1.0.0](LICENSE): for yourself
and your family, for study, research, hobby projects and testing, and for charities, schools, public research,
health and safety bodies and government. You may change it and share it on the same terms. **Any commercial use
needs written permission first**, including using it in or for a business, selling it, or charging to host or run
it for others. To ask, open an issue on this repository. The libraries it bundles keep their own licences (About >
Credits in the app lists them).
