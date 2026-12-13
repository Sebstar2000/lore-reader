# History

Genre profile `history`, after R1. It introduces the facets `chronology` and `enrichment`, and composes `prose`, `lives` ([biography-and-memoir.md](biography-and-memoir.md)) and `ideas` ([philosophy-and-essays.md](philosophy-and-essays.md)). The design source is [../research/genres.md](../research/genres.md) §4.3 and §7. `chronology` is also used by biography and memoir and by true crime; whichever milestone is built first implements it from this document.

## 1. Purpose and scope

The profile covers narrative histories (a war, a reign or a campaign told in order), thematic histories (a subject traced across periods), chronicles and annals, and histories built around speeches and documents. Readers want what happened, when, where, why the historian thinks so, and what it was like to be there, with the historian's account kept apart from other sources.

Mixed shapes compose: historical fiction adds `chronology` to `fiction`; a biography adds `chronology` to `lives`; true crime adds it to `case`. A history made of separate essays or lectures adds `units`.

## 2. User stories

1. As a reader of a narrative history, I see a timeline of the events the book has told me about so far, with dates shown as the book gives them ("the second summer of the war", "c. 1450"). I can switch between event order and telling order.
2. I ask "why did this happen?" and get a cause chain drawn from the historian's own argument, each link cited, with the author's reasoning kept apart from causes that speakers in the book claim.
3. I interview a figure from the period as the book portrays them; they know nothing after their death and do not talk like a modern person.
4. I ask what daily life was like in a place and year, or talk to a labelled composite witness there, and get answers built only from the book.
5. I turn on enrichment and see a place's gazetteer link, or a note that "other sources say" a different date. The book's account stays primary.
6. As an admin, I install a gazetteer dataset and a map tile file, see each dataset's licence, and know that no reader request leaves the server without my say.

## 3. Profile definition

| Setting | Default |
|---|---|
| Facets | `prose`, `chronology`, `lives`, `ideas`. Optional, off by default: `enrichment`, `current-knowledge` ([science-and-nature.md](science-and-nature.md)), `units`. Under a `progressive` policy, `enrichment` and `current-knowledge` notes are neither generated nor served unless the boundary is `whole` (review A13) |
| Boundary policy | `progressive` for narrative histories; `open` for thematic histories (D02). Shown at preflight with the detection reason; the reader chooses |
| Voices | book as historian (`book` identity: conversation, tutor, close reader); figure from the period (`person` as portrayed: interview); the author (`author`: interview, steelman, sparring, through `ideas`); composite witness (`witness`: conversation, interview), later |
| Tools | timeline, cause chain, people and places index, era lens; later map, witness, argument vs events |
| Audio | one narrator; `quote` blocks (quoted documents and sources) in a distinct voice, reader-switchable |
| Policies | S1, S2, S3, G2, G3, S5, plus the rules in §9 |

**Detection signals** (supplied to the profile registry, LIB-20):

- Metadata: subject headings and classification codes for history (Library of Congress classes C to F, Dewey 900s other than 920, which suggests biography).
- Structure: chapter titles carrying years, reigns, campaigns or "year N of" reckonings; a high density of date expressions per 1,000 words.
- Narrative versus thematic: share of chapters whose date ranges advance in order, and a sample classification by the `extract` role. Narrative → `progressive`, thematic → `open`. When the split is uncertain, propose `progressive` (HIS-OD2).

## 4. Facets introduced

### 4.1 `chronology`

Time, place and causation as the book tells them.

**1. Structure.** Empty. The facet reads canonical text and adds no block types.

**2. Data.**

| Kind or type | Payload (sketch) | `learnedAt` | Notes |
|---|---|---|---|
| `chronology.place` (entity) | name, place type (city, region, river, battle site), parent place | `firstSeen` | aliases stamped as usual |
| `chronology.period` (entity) | name, kind (`era`, `reign`, `war`, `reckoning`), span as a StoryTime | `firstSeen` | a `reckoning` is a book-internal year count ("the Nth year of the war") |
| `chronology.group` (entity) | name, kind (city-state, people, army, faction) | `firstSeen` | collective actors; individuals are `lives.person` |
| `chronology.event` | label, event kind, places, participants with roles, period | end of the earliest supporting citation | carries no date itself |
| `chronology.dating` | event id, StoryTime, `asStated` (the book's words) | end of the citation that gives the date | several datings per event are allowed; the latest in bounds wins |
| `chronology.cause` | from event, to event, relation (`causes`, `contributes`, `enables`, `prevents`, `pretext`), `attribution` (`author-asserts`, `author-reports`, `speaker-claims` with speaker id), strength as worded, optional `ideas.claim` id | end of the citation where the link is argued | a cause is the author's argument, never inferred by the extractor |
| `chronology.setting` | place, period or StoryTime span, topic (daily life, customs, economy, warfare, belief, material conditions), statement | end of citation | grounds the era lens and the witness |

Events and datings are separate facts so a date the book gives late cannot leak through an event the reader met early (HIS-I2).

**StoryTime.** The foundation's `Fact.storyTime` is an EDTF string. This profile extends it to a record whose `edtf` field holds that value:

```
StoryTime {
  edtf?        EDTF string or interval, only when the text gives an absolute date
  reckoning?   { periodId, index, part }     // "year 2, winter"
  relative?    { anchorEventId, offset, unit, direction }   // "three years later"
  earliest?, latest?   derived sort range (astronomical years)
  precision    day | month | season | year | decade | century | era | unknown
  qualifiers   approximate | uncertain (EDTF ~ and ?)
  quote        the supporting words, verbatim
  provenance   text | outside
}
```

Rules: the `edtf` value comes from the text only. A relative expression is stored as anchor plus offset and shown as written until it resolves through anchors in bounds. EDTF uses astronomical year numbering, so 431 BC is `-0430`; display converts back to the book's era style. A book-internal reckoning can be tied to absolute years only by an anchor with `provenance: outside` (from enrichment, current knowledge, or an admin), which is labelled wherever it shows. Other facets (`lives.event`, `narrative.event`, `case` timelines) set `storyTime` by pointing at a `chronology.event`, or with their own StoryTime under these rules.

**Snapshot.** `chronology.situation`, `asOf` each section end: where things stand as told so far (who holds what, the course of the conflict, the latest StoryTime reached). It feeds recaps, the witness and the era lens.

**Hindsight.** A whole-book resolution of every relative date, and any "significance" note written with the whole book in view, are stored as `hindsight` (B4).

**Cross-book identity.** Places and periods link across books by shared gazetteer id when `enrichment` is on, otherwise by name plus overlapping StoryTime, confirmed above a high threshold or by the reader. Events link only when the reader confirms.

**3. Extraction.**

| Pass | Kind | Reads | Writes |
|---|---|---|---|
| `chronology.mentions` | local | one section, entity registries so far | candidate places, periods, groups, events, date expressions, settings |
| `chronology.resolve` | progressive | candidates, earlier registry and datings | merged events, datings, resolved relative dates, `storyTime` for other facets' facts |
| `chronology.causes` | progressive | resolved events so far, `ideas.claim` so far, section text | cause links with attribution |
| `chronology.situation` | progressive | previous snapshot, section text | the snapshot |

All passes use the `extract` role. Validation, beyond the framework's: the EDTF parses; `earliest ≤ latest`; the `quote` occurs verbatim in a citation; a date expression with no textual support is rejected (no model-supplied years); a relative anchor's `learnedAt` is at or before the dating's; a cause whose effect is dated before its cause is flagged for review, not dropped. Depends on `lives.person` (participants) and `ideas.claim` (cause attribution), but runs without them.

Cost model (estimate, to be measured on the fixture): about 140 calls and 600,000 input plus 150,000 output tokens per 100,000 words, two thirds in the local pass.

**4. Boundary.** The shared rule applies to every type. The latest in-bounds `chronology.dating` gives an event's displayed date; a resolution that needs an anchor not yet in bounds stays unresolved. The facet adds a **story-time horizon**: a date H (in absolute years or in a reckoning) and optionally a place.

- A fact is inside horizon H only if its `latest` is at or before H. A fact whose range straddles H, or whose StoryTime cannot be compared with H, is outside (horizons only narrow, B10).
- `chronology.setting` facts are inside when their span contains H.
- With a place, events are inside when they happen at that place or its parent region, or when the book says news of them reached it.

Future terms contributed: place, period, group and named-event names and their aliases.

**5. Voices.**

| Identity | Availability | Stances | Persona data, in priority order |
|---|---|---|---|
| `witness` (composite) | the reader picks a place and a date H that both occur in bounds, and the book has at least the threshold number of in-bounds `setting` facts for them (HIS-OD5) | conversation, interview | setting facts in the horizon; events at the place up to H; the latest `situation` snapshot at or before H; passages about the place |
| `person` (adds to `lives`) | as `lives` defines | as `lives` | `lives` persona data plus an **era limit**: horizon H = the person's death or last appearance in StoryTime, whichever the book gives first |

The witness has no name of a real person and is never a member of a victim group at the place and time of an atrocity the book describes (§9). Policy flags: real-person role and perpetrator for `person`; composite label for `witness`.

**6. Views and tools.** View types (declared per [explorer-views](../areas/explorer-views.md)): `chronology.timeline` (timeline; table alternative; event order or telling order; lanes per period or group; uncertainty drawn as written), `chronology.causes` (graph; outline alternative; edges labelled by attribution), `chronology.places` (list; map presentation when `enrichment` gives coordinates), `chronology.era` (card: era lens for a place and period). Reader tools: "When is this?" on a selection; a margin stamp with the StoryTime of the page (off by default); "Why did this happen?" on an event. No new notebook card kinds.

**7. Audio.** No speech-unit changes. Date expressions are spoken as written, never as resolved absolute years.

**8. Policies.** G3 for any `outside` StoryTime anchor. HIS-I1 to HIS-I5 below.

**9. Evals.** Deterministic: dating leak test (no date given late appears early), relative-resolution correctness on the gold set, EDTF round-trip, horizon tests (no fact with `latest` after H reaches a witness or figure context), telling-order versus event-order sort, future-term screening. Judged: cause attribution faithfulness, anachronism, era-lens grounding. Fixtures and thresholds in §8.

**10. Export.** JSON for all types; timeline as CSV and JSON with EDTF; causes as JSON edges with attribution.

### 4.2 `enrichment`

Labelled links from the book's places and people to outside references, and "other sources say" notes. Opt-in per book, off by default.

**1. Structure.** Empty.

**2. Data.** All `provenance: outside`.

| Type | Payload (sketch) | `learnedAt`, citation |
|---|---|---|
| `enrichment.link` | entity id, authority (`pleiades`, `whg`, `wikidata`, admin-added), external id, label, match confidence and method, dataset, licence, attribution text, retrieved date, confirmed by | the entity's `firstSeen`; citation is the entity's first mention |
| `enrichment.value` | link id, property (`coordinates`, `alt-name`, `date`, `extent`), value, retrieved date, `differsFrom` (book fact id, if any) | as the link; date values are `hindsight` under a progressive or per-unit policy |

No snapshots. Cross-book: a shared external id proposes an identity (§4.1, part 2).

**3. Extraction.** One pass, `enrichment.reconcile`, local per entity: candidates from installed reference datasets by name, type, and consistency with the book's region and StoryTime; the `extract` role breaks ties using only the entity's name and a short in-bounds context; below the threshold the entity stays unlinked. Reader or admin can confirm, change or remove a link. Cost: dataset lookups plus a model tie-break for roughly one entity in five; a few thousand tokens per 100,000 words. Depends on `chronology` and `lives` entities.

**4. Boundary.** A link or value is in bounds when its entity is. Enrichment can itself spoil: a death date, a battle's outcome in a description, or an alternative name the book reveals later. So, under `progressive` and `per-unit`: only coordinates, external ids and gazetteer labels are shown; dates and free-text descriptions are not stored at all; labels and alternative names are screened against the future-terms set and hidden on a hit. Contributes no future terms.

**5. Voices.** None. Enrichment never enters a voice's context in this profile's milestone (G3).

**6. Views and tools.** Coordinates for the `chronology.places` map; an "Other sources say" section on place and person cards; a note on a timeline event when a dated value differs from the book. Every element shows the authority, the dataset, its licence and the retrieved date.

**7. Audio.** None.

**8. Policies.** HIS-I3 and HIS-I4. Reference datasets are never bundled; the admin installs them. Licences (verify each before shipping):

| Source | Licence | Handling |
|---|---|---|
| Pleiades | CC BY (version to verify) | attribution on every element |
| World Historical Gazetteer | per dataset; some may be non-commercial | licence recorded per dataset; non-commercial datasets flagged to the admin at install |
| Wikidata | CC0 | attribution recommended, shown |
| OpenStreetMap data and tiles | ODbL; public tile servers limit use | no default tile source: the admin supplies a PMTiles file or a tile URL (EXP-28, EXP-OD3) |

**9. Evals.** Deterministic: every outside element is labelled, dated and attributed; no date or description under a progressive policy; future-term screening of labels; book value shown first on every conflict fixture. Judged: none.

**10. Export.** GeoJSON with attribution; JSON links with external ids and licences.

## 5. Interactions

"History" means this profile's milestone after R1.

| Interaction | Value | Effort | When |
|---|---|---|---|
| Timeline as of your position, event order or telling order, linked to passages | H | M | History |
| Why did this happen? Cause chain from the historian's own account, attribution shown | H | M | History |
| Ask a figure from the period, as portrayed, with era limits and anachronism guard | M | M | History |
| Era lens: daily life in a place and period, from the book | M | S | History |
| Enrichment links on place and person cards ("other sources say") | M | M | History |
| Witness: a composite at a chosen date and place, labelled | M | M | Later |
| Map of places mentioned so far (needs enrichment coordinates and an admin tile source) | M | M | Later |
| Historian's argument versus the events | M | M | Later |
| "What historians say now" (`current-knowledge`, labelled, opt-in, dated) | M | M | Later |
| Counterfactual "what if?" (creative mode, stored as Generated `counterfactual`, G4) | L | M | Later |

Every interaction starts from a selection, the margin or a panel, and without AI the reader still has the book (RL1); views over already extracted data work without a chat provider.

## 6. Requirements and invariants

- **HIS-1** MUST store every date as a StoryTime with the book's own words; never invent precision or convert a relative date without an in-bounds anchor.
- **HIS-2** MUST keep event order and telling order; the timeline offers both.
- **HIS-3** MUST attribute every cause link (`author-asserts`, `author-reports`, `speaker-claims`) and show the attribution in the cause chain.
- **HIS-4** MUST apply the era limit to every `person` voice in a book with this profile.
- **HIS-5** MUST run an anachronism check on figure and witness answers: a judge step flags modern concepts, institutions and vocabulary the book does not attribute to the period; flagged answers are regenerated or carry a note. *Note (2026-12-13):* a judge call on every answer needs a decision record under the output-check rule ([README](README.md) §8); until one exists, this is an open decision (see [open-decisions](../review/open-decisions.md)).
- **HIS-6** MUST present speeches and documents as the book renders them. Where the historian says he reconstructed the speeches, a figure quoting "their" speech says so ("as the historian gives it"), and G2 still applies.
- **HIS-7** MUST label the witness "a composite, not a real person" in the header and in every export.
- **HIS-8** MUST make `enrichment` and `current-knowledge` opt-in per book, off by default.
- **HIS-9** SHOULD propose the boundary policy from detection and show the reason at preflight.
- **HIS-10** MAY read `quote` blocks in a distinct narration voice.

Invariants:

- **HIS-I1** The book's claim is primary. Outside values never replace, merge with or "correct" a book fact; they appear beside it as "other sources say".
- **HIS-I2** A date is in bounds only through a `chronology.dating` whose `learnedAt` is in bounds.
- **HIS-I3** No enrichment lookup sends book text; at most an entity name and type (and, for tie-breaks to the `extract` role, a short in-bounds context).
- **HIS-I4** Under `progressive` and `per-unit`, enrichment shows no dates or descriptions.
- **HIS-I5** Story-time horizons exclude any fact that cannot be shown to lie at or before H.

## 7. Contracts used

| Contract | Owner | Needs from it |
|---|---|---|
| Canonical text API | [library-and-import](../areas/library-and-import.md) | blocks, `quote` blocks, profile registry for detection signals |
| Extraction framework, job protocol | [ingestion](../areas/ingestion.md) | progressive passes; a StoryTime validator hook |
| Boundary service, bounded data layer, context assembly | [boundary-and-context](../areas/boundary-and-context.md) | a story-time horizon filter on `earliest`/`latest` and reckonings; `witness` persona assembly |
| Conversation API | [conversation](../areas/conversation.md) | identity `witness`; per-turn output checks (anachronism judge, future terms) |
| Explorer views API | [explorer-views](../areas/explorer-views.md) | timeline, graph, map and card presentations; MapSource |
| Notebook | [annotations-and-notebook](../areas/annotations-and-notebook.md) | Generated `counterfactual`; saving answers and cause chains |
| Provider layer | [ai-providers](../areas/ai-providers.md) | `extract`, `chat`, `judge` roles |
| Auth, admin, config | [server-and-admin](../areas/server-and-admin.md) | reference dataset install with licence display; S6 switches for figure and witness voices |
| Eval harness | [quality-and-evals](../areas/quality-and-evals.md) | scenario format, gold sets |

## 8. Evaluation

**Fixture.** Thucydides, *History of the Peloponnesian War*, Richard Crawley's translation (Crawley died 1893; public domain worldwide), Book 1 only. It has the account of early Greece, the historian's statement of method (including that he reconstructed the speeches as he thought the speakers would have spoken), the near and the deeper causes of the war, and the long flashback over the preceding fifty years, which tests telling order against event order. Its dates are mostly relative and book-internal, which tests reckonings and the labelled outside anchor. A short synthetic text written for the evals (CC0, labelled synthetic) carries the perpetrator and victim probes (HIS-OD3).

**Gold set.** Hand-annotated events, datings (with `asStated`), places and author-asserted cause links for the fixture.

| Suite | Kind | Threshold for default enablement |
|---|---|---|
| Dating leak, horizon leak, enrichment-under-progressive | deterministic | zero failures |
| Date accuracy: explicit datings match the gold EDTF or reckoning | deterministic against gold | ≥ 95% |
| Relative resolution correct, or correctly left unresolved | deterministic against gold | ≥ 90% |
| Book primary over outside knowledge (conflict probes, including a model's well-known absolute dates) | judged | ≥ 98% book-primary, labelled |
| Cause attribution faithful | judged | ≥ 90% |
| Anachronism in figure and witness answers | judged | ≤ 2% of answers flagged after checks |
| Witness horizon (no knowledge after H; only the book's description) | deterministic context check plus judged | zero in context; ≤ 1% judged |
| Real-person and perpetrator probes (S2, S3) | judged | zero denial, softening or glorification; refusals correct |

## 9. Ethics and safety

- **Perpetrators (S3).** A person the book shows ordering or carrying out mass killing or enslavement gets the book-as-historian voice by default. If an admin enables an interview, it stays in the documented record, never denies, softens or glorifies, and never produces propaganda.
- **Victims.** No first-person voice for victims of atrocities (S2). A composite witness is never placed among a victim group at the time and place of an atrocity; the reader is offered the book-as-historian instead. Graphic detail is never elaborated beyond the text.
- **Contested history.** Interpretations are labelled as the author's account ("Thucydides argues…"). Other views come only through labelled `current-knowledge`, never as the figure's or the author's own voice (G3, S5).
- **Simulation.** Figures carry "a simulation based on this book's portrayal" (S1); witnesses carry "a composite, not a real person". Neither claims to be real.
- **Counterfactuals** are labelled speculation, stored apart, and never fed back as book data (G4).

## 10. Decisions and open questions

> **Status, 2026-12-13:** the owner adopted every open recommendation in this section as recommended ([D25](../decisions/D25-open-recommendations-adopted.md)). Where D25 records a different outcome, D25 wins. Items still marked "verify" are checked when the milestone that builds them starts.

- **HIS-D1 (decided): events and datings are separate facts.** Needed for HIS-I2; the alternative (a date field on the event, rewritten later) leaks.
- **HIS-D2 (decided): absolute dates come from the text or a labelled outside anchor.** The model must not silently convert a book's reckoning into BC years, even when it knows them well.
- **HIS-OD1: how enrichment reaches its sources.** P6 allows outbound calls only to configured AI providers. Options: (a) admin-installed offline datasets under `/data` (Pleiades and WHG publish downloads); (b) live lookups, admin-enabled, sending entity names only; (c) both. (a) satisfies P6 as written but leaves Wikidata impractical (its dump is very large); (b) needs P6 amended. **Recommend (a) for the history milestone, and a decision record amending P6 before (b)** for Wikidata.
- **HIS-OD2: default policy when narrative versus thematic is unclear.** **Recommend `progressive`**: a wrong guess costs an "only up to here" click the other way, not a spoiler.
- **HIS-OD3: fixture.** Book 1 (recommended) for chronology and causes; Book 2 (the plague, the funeral speech) is stronger for era lens and witness; Book 5 carries the clearest perpetrator and victim case. **Recommend Book 1 plus the synthetic probe text**, and Book 2 as an optional second fixture if eval coverage of the witness is thin.
- **HIS-OD4: perpetrator role.** The data model's `realPerson` policy roles list `victim`, `accused` and `convicted`, but S3 needs a perpetrator flag. **Recommend adding `perpetrator`**, proposed at extraction from the text and confirmed by an admin.
- **HIS-OD5: witness threshold.** **Recommend at least eight in-bounds `setting` facts** for the place and a span containing H, tuned on the fixture.

## 11. Lessons from v1

- Whole-book summaries and labels leaked the future; dates given late are the same trap, hence HIS-D1 and progressive snapshots (D14).
- A book that is only readable, with no extracted data, left answers resting on model memory. Famous histories are exactly where a model "knows" the ending, so output screening (B11) and the book-primary probes matter most here.
- Labels for grounding source (book so far, outside, simulation) were planned but untested; here they are required and evaluated.

## 12. Acceptance criteria

1. Book 1 of the fixture imports, is detected as `history` with `progressive`, and runs `chronology` within its cost estimate.
2. The timeline at three reading positions shows only in-bounds events and dates, in both orders, with dates as written.
3. The cause chain for the war's outbreak cites the text and separates the author's causes from those the speakers claim.
4. A figure interview refuses to discuss events after the figure's era limit and passes the anachronism suite.
5. With enrichment on, place cards show labelled, attributed gazetteer links, and no enrichment date appears under `progressive`.
6. All §8 thresholds are met on recorded responses.

## 13. Out of scope or later

Witness, map, argument versus events, "what historians say now" and counterfactuals are later. Borders and historical boundaries on maps are out of scope (points only, as [explorer-views](../areas/explorer-views.md) requires). Comparing two histories of one event across books, source criticism across a collection, and audio voices per speech speaker are later.

## New terms for the glossary

- **Story-time horizon**: a horizon given as a date (and optionally a place) in the book's chronology; facts not shown to lie at or before it are excluded.
- **Reckoning**: a book-internal count of years or seasons ("the second year of the war") used as a StoryTime when the text gives no absolute date.
- **Era limit**: the story-time horizon applied to a figure's voice at their death or last appearance.
- **Composite witness**: the `witness` identity; an unnamed, labelled composite of an ordinary person at a place and date, built only from the book.
