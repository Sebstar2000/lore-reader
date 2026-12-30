# Changelog

Versions of Lore Reader, newest first. Below 1.0.0, each milestone on the [roadmap](spec/roadmap.md) raises the middle number and fixes raise the last one. Lore upgrades its own data, after taking a backup.

## 0.1.0

The web alpha: the first version meant to be used. One household can run its own Lore, read in any modern browser, and talk with its books. Start with the [setup guide](https://github.com/Sebstar2000/lore-reader/blob/v0.1.0/server/docs/self-hosting.md).

### What you can do

- **Read** EPUB and TXT books on a phone, tablet or computer, in pages or by scrolling, with your own type and colours, read-aloud, and your place kept in step between devices.
- **Mark and write**: highlights, notes, bookmarks and a notebook you can export.
- **Talk with a book** as you read. Answers quote the text and link to the passage, and Lore gives the AI nothing past where you are unless you open the whole book.
- **Talk to a character**, who knows only what they know by your page, once an admin has prepared the book, or **to the author**, whose positions come from the text.
- **Select a word, phrase or sentence and choose "Explain this"** for a short explanation of what it means there. General knowledge from outside the book is marked, and an admin can turn it off.
- **Pick up the thread**: "Who is this?" and "Where was I?", up to your page only.
- **Search** by words or by meaning, with a small model that runs inside Lore.
- **Add free public-domain books** from Project Gutenberg.
- **Run it for a household**: invites, accounts an admin can manage, private and shared books, AI keys stored encrypted, a monthly spending limit, estimated costs shown before a book is prepared, and daily backups.

### Known limits

- It is an alpha. Keep your own copies of your books, and backups off the machine.
- A model may remember a well-known story from its training. Lore does not send it what lies ahead when it answers, but cannot make it forget, and answers can be wrong.
- Preparing a book sends its full text to the AI provider you choose. Characters need this; reading and the built-in search do not. Once a model is chosen for it, uploading any book, private ones included, also sends samples of it straight away, unless an admin turned that check off first.
- The spending limit is counted from Lore's own estimates, so a provider's bill can differ. Set a limit at the provider too.
- Lore's own backups do not contain the book files. The setup guide has a way to keep a full copy off the machine.
- Models running on your own computer, and the guide's Tailscale steps, have not been tested with this version.
- Lore does not show admins other people's notes or conversations, but an admin can reset anyone's password, and whoever runs the computer can read its data.
- Sign-in is by password only: no passkeys or second factor yet.
- There is no offline reading and no app yet, and a few admin tasks, such as restoring a backup or adding an AI model Lore doesn't know, need the command line or the API.
- The interface is in English, and book knowledge has been tested on English books only.
- No screen-reader pass has been done by hand yet. Automated accessibility checks run on every change.
