# Character relationship and knowledge records

This feature reuses the existing memory record envelope. It does not add a database, IndexedDB store, schema version, or model request.

## Directional relationships

Use one record per direction:

- `subjectId`: the character whose attitude or relationship is being described.
- `objectId`: the other character.
- `proposition`: a concrete natural-language description, including evidence or change when useful.
- `truthStatus`, `knowledgeStatus`, `confidence`, and `sourceRefs`: preserve epistemic status and provenance.

For example, `林 → 苏` and `苏 → 林` are separate records. Never synthesize one from the other. Prefer qualitative descriptions over a single numeric affection score.

## Character knowledge

Use `recordType: "knowledge"` and group by the knower:

- `subjectId`: the character who knows, heard, inferred, or suspects something.
- `objectId`: optional entity, person, event, or clue the information concerns.
- `visibility: "character_scoped"`: required for the character knowledge projection; author-only notes are not treated as something the character knows.
- `knowledgeStatus`: how it was acquired, such as `observed`, `told`, `inferred`, or `guessed`.
- `truthStatus`: whether the content is confirmed, disputed, rumor, hypothesis, or otherwise uncertain.

A rumor remains a rumor even if a character believes it. A character's knowledge does not become another character's knowledge without a plausible observation, communication, or inference path.

## Efficiency and lifecycle

The projections are read-only and operate on already retrieved records. Version updates continue to use `supersede_record` with the existing logical ID; corrections and retractions keep using the existing journal. No embedding, reranking service, background model, or additional API is used.

## Explicit knowledge transfer chains

A knowledge record may include a structured provenance reference when one character acquired information from another:

```json
{
  "recordId": "source-knowledge-record-id",
  "fromCharacterId": "苏",
  "toCharacterId": "林",
  "channel": "told"
}
```

The referenced source must be a `character_scoped` knowledge record whose `subjectId` matches `fromCharacterId`. Supported channels include `told`, `overheard`, `read`, `shown`, and `inferred`. An ordinary chat-message source reference is only provenance for the current memory update; it does not prove that a character told another character anything.

The transfer projection keeps both the source and recipient truth/knowledge statuses. If the source knowledge was later retracted, the historical transfer remains visible but is explicitly marked as retracted; this does not imply that the recipient received a correction. If 苏 reports a rumor and 林 records it as a hypothesis, both labels remain visible; the plugin does not upgrade, reconcile, or silently correct either character's belief. Unresolved source references are omitted from the transfer-path view rather than guessed.

## Event evidence for relationship changes

When a relationship meaningfully changes, supersede the prior directional relation record and cite an existing event record in `sourceRefs`:

```json
{ "recordId": "event-record-id", "role": "caused_by" }
```

Use `role: "evidence"` when the event supports the relationship description but is not asserted as its direct cause. Only referenced records of type `event` are resolved as relationship evidence. If an event record is later retracted, the link remains visible but is labeled as retracted rather than presented as an unquestioned fact. Missing references, ordinary chat-message references, non-event records, and system-only records are not promoted into causal explanations.

## Character goals

Use `recordType: "goal"` for a character-owned desire or objective:

- `subjectId`: the character who owns the goal.
- `objectId`: optional target, person, or object.
- `goalStatus`: `active`, `blocked`, `paused`, `completed`, or `abandoned`.
- `proposition`: describe the desire, motivation, constraints, and possible cost in natural language.

Goals are author reference by default. Knowing that a character has a goal does not mean other characters know it. Use a separate character-scoped knowledge record when another character learns about it. Goals can conflict or obstruct one another. Explicit goal links may use `sourceRefs` with `conflicts_with`, `supports`, `depends_on`, or `blocks` and another goal record ID; the projection never infers a conflict merely because two goals share a target. The projection does not turn goals into tasks for the protagonist. Only meaningful changes should supersede the prior goal record. Completed and abandoned goals remain available as historical retrieval records but are omitted from the current-goals prompt section.

## World event lifecycle

Use `recordType: "event"` with `eventStatus` set to `planned`, `active`, `paused`, `resolved`, or `cancelled`. Optional `subjectId`, `objectId`, `location`, and `participants` identify the actors and setting involved.

An event may cite another event in `sourceRefs` with a role such as `caused_by`, `leads_to`, `depends_on`, or `blocks`; only explicit references are shown as causal links. Later-retracted source events remain labeled as retracted. The current-event projection includes only planned, active, and paused events. Resolved and cancelled events remain ordinary historical records. The projection is a context organizer, not a background scheduler: it does not advance story time, invent events, or call another model. The primary model remains responsible for writing off-screen developments and updating event status when a meaningful change occurs.

## Narrative pressure projection

The prompt may include a compact pressure map derived only from explicit links between current goals and events. Goal links can use `conflicts_with`, `supports`, `depends_on`, or `blocks`; active events may reference a goal with `blocks_goal` or `advances_goal`. Matching target names or similar prose never creates an inferred conflict. The pressure map is a reminder of existing tensions, not a scene order or a requirement to resolve them immediately.
