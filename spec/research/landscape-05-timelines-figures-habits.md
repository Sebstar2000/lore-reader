# Landscape 05: Timelines/maps, historical-figure chat, self-help practice tools, book AI

Phase 2 landscape report (Sonnet subagent).
Date: 2026-12-11

## Summary and design lessons

Search was limited (web search only; GitHub API and most sites blocked), so many items rest on search snippets or prior knowledge and are flagged under Unverified items.

1. Keep a hard provenance split. Every timeline event, map pin or figure answer is tagged `book` (cited passage, position-gated) or `enrichment` (Wikidata/gazetteer). Enrichment is off by default, visually distinct, and never enters character prompts silently.
2. Store dates as EDTF strings plus a book-quote span, not as plain ISO dates. Render uncertainty ("c. 1450", "spring 1812") instead of inventing precision.
3. Gate timelines and maps by reading position like everything else: an event or place appears only once the book has mentioned it.
4. Historical-figure chat is a labelled simulation grounded in the book text. Refuse to invent quotes; mark the persona as an AI reconstruction; handle perpetrators, victims and living people by explicit policy rather than model default.
5. Self-help: turn advice into small, user-edited practices; check-ins are opt-in, quiet by default, and never use guilt or streak pressure. Health-adjacent content gets a fixed safety layer (no diagnosis, no dosing, crisis signposting).
6. Commercial readers confirm the pattern: position-limited book AI exists (Kindle, Google Play Books), but none of the verified ones offer character personas, timelines or practices. That is Lore's differentiation, and spoiler discipline is the table-stakes expectation.

## Timelines and maps

- TimelineJS (Knight Lab) is a JSON/Google-Sheet-driven storytelling timeline with media slides. Good presentation reference; its data model (start/end date, headline, text, media) is simple and can be generated from book-derived events.
- vis-timeline is a flexible, zoomable, interactive time-axis component (items, ranges, groups). Better fit for a dense in-reader panel than TimelineJS's slide format; ranges map well to reigns, careers and campaigns.
- StoryMapJS (Knight Lab) is a slide-per-place narrative map. Fits "follow the journey as you read" but is hosted-tool oriented; reuse the idea, not necessarily the code.
- Leaflet (raster-tile web maps) and MapLibre GL JS (vector maps, a fork of the last open Mapbox GL release) are the map renderers. Both are permissive. Self-hosters need a tile source: public OSM tiles have a usage policy that forbids heavy use, so the spec should say "bring your own tile provider or PMTiles".
- Historical gazetteers: Pleiades covers the ancient Mediterranean world; World Historical Gazetteer (WHG) aggregates historical place names with date ranges and links to other gazetteers. Both support place reconciliation (book name -> gazetteer id) with confidence and require attribution. Modern basemaps misrepresent historical borders, so show points, not borders, unless a dated source exists.
- Wikidata (CC0) is useful for dates, coordinates and identifiers of people/places/events. Risk: book facts and Wikidata facts conflict (different dates, alternative spellings, contested attributions, or fiction-in-history). Rule: the book's claim is displayed as the primary entry; a differing Wikidata value is shown only as an opt-in "other sources say" note, never merged or used to "correct" the book.
- Reading apps and study tools: Kindle X-Ray (characters/terms) and Kindle Recaps (series refreshers, reported by Amazon) are the closest verified analogues; I found no verified mainstream reader with a per-book timeline or map. Timelines are mostly found in study tools and wikis, so this is a relatively open space.
- Fuzzy dates: EDTF (Library of Congress, ISO 8601-2 basis) supports approximate (`1450~`), uncertain (`1450?`), unspecified digits (`14XX`), seasons (`1812-21`), intervals and sets. Recommendation: a `date_edtf` field, a derived sort range (earliest, latest) for layout, a `precision` enum, and the supporting quote. Relative expressions ("three years later") are stored as an unresolved anchor plus offset and shown as such.

## Historical-figure chat: failures and rules

Documented cases:
- Historical Figures app (Jan 2023): reported by multiple outlets as offering personas including Nazi leaders; the Himmler persona was reported as calling the Holocaust "abhorrent" and denying his role, a historian noted no evidence for a regretful Hitler, and the developer reportedly said the model was trained to be uncontroversial. Criticism: sanitising perpetrators, fabricated attributions, simulation presented as the person.
- Hello History: store listing itself tells users to validate facts; a user review complained of whitewashing. Other products (Character.AI-style bots, Khanmigo's figures, museum deployments) are known to exist; I could not verify specific incidents (see Unverified).
- Recurring failure classes: invented quotes stated as fact; anachronism (modern values, vocabulary, knowledge); sanitising or glorifying; confident answers about things the figure could not know; no disclosure that this is a simulation; engagement-optimised flattery; handling of victims and living people.

Design rules for Lore:
1. Ground in the book: answers cite passages; if the text is silent, say "the book doesn't say" rather than extrapolate.
2. Position-bounded knowledge: the figure knows only what the reader has been told so far (plus the figure's own era limits), and cannot discuss events after the figure's death or beyond the cutoff unless framed as an author or narrator.
3. No fabricated quotations: direct quotes only from book text, shown verbatim with location; everything else is paraphrase and labelled as such.
4. Persistent "AI simulation, not the real person" label, plus a note on first open per figure.
5. Perpetrators of atrocity: do not give a persona softened or apologetic stances not in the sources; prefer a narrator/historian mode, or a persona that stays in the documented record and refuses denial or glorification. Never generate propaganda-style content in their voice.
6. Victims and ordinary people named in the book: default to no persona; offer narrator-mode summaries instead.
7. Living people and recently deceased: no persona by default; if enabled for authors, restrict to the author's published statements in the book and avoid private or invented opinions.
8. Anachronism guard: system prompt states the figure's era, and a review step flags modern concepts the text does not attribute to them.
9. Offer an easy "talk to the author or narrator" or "ask the book" alternative to any persona, and let admins disable personas per book or category.

## Self-help practice tools

- Loop Habit Tracker (open source, Android): strengths are offline, no account, a habit-strength score that decays gradually instead of an all-or-nothing streak. Lesson: use a forgiving score.
- Habitica: gamification (HP loss for missed tasks) motivates some users but is widely reported to induce guilt; Streaks (iOS) is clean but streak-centric. Lesson: gamification is optional and off by default.
- Spaced practice: apply spaced-repetition ideas to practices (revisit a practice after 1, 3, 7, 21 days) with a "still relevant?" prompt, not just a checkbox.
- AI journaling/coaching apps exist, but I did not verify specifics; take from the field generally: reflective questions beat advice; the model should reflect and summarise the user's own words.
- Evidence check: for each practice, store the book's claim, its cited support in the text, and a confidence label (anecdote, author opinion, cited study). Do not add external studies silently; offer an opt-in "check this claim" that is clearly labelled as external and fallible.
- Helpful vs naggy: user sets cadence at creation; one quiet daily/weekly digest rather than per-habit pings; no streak-loss messaging; snooze/pause/archive always one tap; missed days prompt "adjust or drop?" rather than guilt; no notification at all by default in a self-hosted server without push.
- Safety norms: not a substitute for professional care; no diagnosis, medication, dosing, or eating/fasting prescriptions; detect crisis language (self-harm, abuse, acute distress) and respond with brief supportive text plus region-configurable crisis resources (admin-configurable list, e.g. local hotline numbers), then stop practice-coaching mode. Strip or flag book advice that is medical in nature and show "talk to a clinician". Journal data stays local, is exportable and deletable.

## Book AI in commercial readers

- Kindle "Ask this Book": verified through multiple news reports (Dec 2025). Launched on the iOS Kindle app in the US; answers are limited to the reader's position by default ("spoiler-free"), with an option to ask about the whole book; invoked via highlight -> "Ask" or the in-book menu; Amazon said expansion to Kindle devices and Android would follow. Kindle Recaps (series refreshers) also reported by Amazon.
- Google Play Books: Book insights is reported as spoiler-free answers using text up to the reader's position, in selected English ebooks (experimental, may be wrong). Separately, eligible purchased books can be added to a Gemini Notebook for grounded Q&A, audio overviews, quizzes.
- Readwise Reader (Ghostreader), Apple Books: no verified information from this search. Prior knowledge: Ghostreader offers prompts (summarise, define, chat with document) in Reader; Apple Books has no confirmed equivalent. Treat as unverified.
- Gap: none of the verified products offer character/author personas, timelines or maps, or practice tracking.

## Licence notes

(From prior knowledge unless marked; GitHub API access was blocked, so confirm before shipping.)
- TimelineJS3: MPL-2.0 (believed). vis-timeline: dual Apache-2.0 / MIT. StoryMapJS: MPL-2.0 (believed). Leaflet: BSD-2-Clause. MapLibre GL JS: BSD-3-Clause.
- All compatible with an AGPL server and MPL-2.0 clients; MPL-2.0 libraries can be bundled but modifications to those files must be published.
- Pleiades data: CC BY (attribution; version believed 3.0). WHG: conflicting wording found: licensing page says "CC BY 4.0 Non-Commercial", public data page says CC BY 4.0; per-dataset licences and contributor-held licences govern; treat as possibly non-commercial and check each dataset. WHG includes TGN data under ODC-By.
- Wikidata: CC0, safe to cache and display; attribution not required but recommended.
- OSM data: ODbL with attribution; public tile servers have usage limits.
- EDTF: a published specification; no licensing obstacle to implementing.

## Unverified items

- Licences of TimelineJS, vis-timeline, StoryMapJS, Leaflet, MapLibre (GitHub API blocked).
- Pleiades licence version; EDTF specifics (not searched).
- Character.AI historical bots, Khanmigo figures, museum deployments, academic critiques: no sources retrieved.
- Readwise Ghostreader and Apple Books features.
- Loop, Habitica, Streaks specifics and AI journaling app details (from general knowledge).
- Kindle Android/device rollout status as of December 2026; whether Ask this Book is now broader than the US iOS app.
- Google Book insights availability and language coverage as of December 2026.

## Sources

- https://www.nbcnews.com/tech/tech-news/chatgpt-gpt-chat-bot-ai-hitler-historical-figures-open-rcna66531
- https://www.popsci.com/technology/historical-figures-app-chatgpt-ethics/
- https://forward.com/news/532624/artificial-intelligence-historical-figures-chat-nazis/
- https://oecd.ai/en/incidents/2023-01-24-6538
- https://apps.apple.com/us/app/-/id1659654111 (Hello History listing)
- https://www.macrumors.com/2025/12/15/kindle-app-ios-gains-in-book-ai-chatbot/
- https://9to5mac.com/2025/12/15/kindle-ask-this-book-ai-powered-feature-launches-in-ios-app/
- https://engadget.com/ai/kindles-in-book-ai-assistant-can-answer-all-your-questions-without-spoilers-190609961.html
- https://www.aboutamazon.com/news/books-and-authors/kindle-recaps-feature-ebook-series-refreshers
- https://blog.google/products-and-platforms/platforms/google-play/book-insights/
- https://9to5google.com/2026/08/27/gemini-notebook-play-books/
- https://whgazetteer.org/licensing
- https://whgazetteer.org/public_data
