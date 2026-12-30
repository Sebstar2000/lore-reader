# Changelog

Versions of Lore Reader, newest first. Below 1.0.0, each milestone on the [roadmap](spec/roadmap.md) raises the middle number and fixes raise the last one. Lore upgrades its own data, after taking a backup.

## 0.1.0

The web alpha: the first version meant to be used. One household can run its own Lore, read in any modern browser, and talk with its books. Start with the [setup guide](https://github.com/Sebstar2000/lore-reader/blob/main/server/docs/self-hosting.md).

### What you can do

- **Read** EPUB and TXT books on a phone, tablet or computer, in pages or by scrolling, with your own type and colours, read-aloud, and your place kept in step between devices.
- **Mark and write**: highlights, notes, bookmarks and a notebook you can export.
- **Talk with a book** as you read. Answers quote the text and link to the passage, and Lore gives the AI nothing past where you are.
- **Talk to a character**, who knows only what they know by your page, or **to the author**, whose positions come from the text.
- **Select a word, phrase or sentence and choose "Explain this"** for a short explanation of what it means there. General knowledge from outside the book is marked, and an admin can turn it off.
- **Pick up the thread**: "Who is this?" and "Where was I?", up to your page only.
- **Search** by words or by meaning, with a small model that runs inside Lore.
- **Add free public-domain books** from Project Gutenberg.
- **Run it for a household**: invites, accounts an admin can manage, private and shared books, AI keys stored encrypted, a hard monthly spending limit, costs shown before a book is prepared, and daily backups.

### Known limits

- It is an alpha. Keep your own copies of your books, and backups off the machine.
- A model may remember a well-known story from its training. Lore never sends it what lies ahead, but cannot make it forget.
- Preparing a book sends its full text to the AI provider you choose. Characters and authors need this; reading and search do not. Once a model is chosen for it, adding a book also sends short samples, unless an admin turns that check off.
- Sign-in is by password only: no passkeys or second factor yet.
- There is no offline reading and no app yet, and a few admin tasks, such as restoring a backup or adding an AI model Lore doesn't know, need the command line or the API.
- The interface is in English, and book knowledge has been tested on English books only.
- No screen-reader pass has been done by hand yet. Automated accessibility checks run on every change.
