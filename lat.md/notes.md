# Notes

Note modules own one canonical Tiptap document format, serialized persistence, editor behavior, file references, and meeting relationships.

- [[calendar]] supplies immutable event and attendee snapshots.
- [[transcription]] supplies ordered transcript capture.
- [[apps/web/src/lib/note-table.ts]]
- [[convex/noteDocument.ts]]

## Document session and persisted format

The note document session is the only writer and stores fail-closed canonical Tiptap JSON after explicit ingestion conversion.

The note document session is the authoritative module for note hydration, local
draft recovery, remote reconciliation, debounced saves, per-note in-flight save
serialization, and flush-on-navigation behavior. The note page remains a view
adapter: it projects session documents into Tiptap and must not rebuild save or
draft ordering with local effects and refs. Persisted note content has one
fail-closed format: canonical Tiptap document JSON. Markdown paste, import, and
chat-response capture are explicit ingestion paths that convert to that format
before saving; stored-content readers do not repair Markdown, malformed JSON,
unowned images, or legacy document shapes.

Persisted note bodies are split across two rows per note: `noteDocuments`
holds `searchableText` plus the project and archive projections its indexed
full-text search path needs, and `noteContents` holds the Tiptap JSON. Note
catalog queries return metadata only; search, chat-context, and project readers
load the index row through `requirePersistedNoteDocument`, and only editor,
sharing, save, and revision paths load the editor JSON through
`requirePersistedNoteDocumentWithContent` in [[convex/noteDocument.ts]]. [[convex/noteRecords.ts]] owns project and archive
transitions across both records, so callers cannot update metadata without its
matching required search projection in the same transaction. Note catalog rows
do not accept or store document bodies, and editor JSON is read only from its
side table as described in [[convex#Large field placement]].

## Note archive transitions

One note archive helper moves the note, its search projection, its calendar relationship projections, and its chats together.

`setNoteArchived` in [[convex/noteRecords.ts]] is the only note archive
transition. Note trash and restore, project trash, and the implicit unarchive
performed by saving or restoring a version of a trashed note all enter through
it. It updates the note and document projection, mirrors `noteIsArchived` onto
calendar attendee and company associations, and applies the state to the
note's chats in the same transaction through
`chats.applyNoteArchiveStateToChatsBatch` in [[convex/chats.ts]]. Chat batches
beyond the first continue asynchronously through
`chats.applyNoteArchiveStateToChats`, and each continuation is fenced on the
note's current archive state, so a continuation
left over from an earlier trash or restore stops instead of undoing a newer
transition. Every chat archive transition, user- or note-driven, records its
`archiveCause` and pauses or resumes linked automations; restoring a note
restores only chats it archived (and legacy chats without a cause), leaving
chats the user trashed independently in trash.

## Editor files and images

Open-source Tiptap extensions own document flow and image interaction while Graneri owns authenticated storage, file metadata, and custom node views.

The note editor's `/` command menu uses Tiptap's open-source suggestion,
list/task, table, horizontal-rule, and image extensions for block styling and
insertion. Image picker, paste, and drop behavior also use the open-source
file-handler extension. Authenticated binary upload
goes directly to the Convex `/api/note-images` HTTP action; there is no Tiptap
cloud or Vercel Blob storage path. The Tiptap node persists both its display URL
and the canonical `noteImageId`, plus display-only alignment, caption, and width
attributes. Graneri owns the free image toolbar and caption node view; Tiptap's
open-source resizable node view owns drag geometry. Image replacement reuses the
same Convex uploader and updates the selected node in place, while the normal
note document session remains the only writer of note content. Note image node
views request lazy loading and asynchronous decoding so off-screen document
media does not compete with editor hydration.
File and image node selections share one visible block outline so their
ProseMirror selection state is clear without application-owned selection state.
Editable note prose and rendered chat Markdown share the semantic typography
contract in [apps/web/src/styles/prose.css](../apps/web/src/styles/prose.css);
editor-only node geometry and interaction styling remain in
[apps/web/src/styles/note-editor.css](../apps/web/src/styles/note-editor.css).

Files are Tiptap block atoms inside that same canonical document rather than a
separate list beneath the editor. A file node persists its durable
`noteAttachmentId`, filename, media type, and byte size; its signed download URL
is resolved only after an authenticated click. StarterKit's trailing-node
extension guarantees a paragraph after a terminal file block, so the normal
Tiptap cursor and editing commands can continue immediately below it.
The `/` menu places File directly after Image and sends manually selected files
to the authenticated Convex `/api/note-files` action. That boundary derives the
media type from the bytes, accepts bounded UTF-8 text, images, PDF, DOCX, XLSX,
and PPTX inputs, and inserts only the returned durable metadata into the editor.

## Table interaction

One table module owns geometry, controls, selection preservation, resizing, movement, and duplication semantics.

`apps/web/src/lib/note-table.ts` is the single table-interaction module. It owns
rendered table geometry, edge-control visibility and drag reversal, column
resize normalization, menu-target lifecycles, selection preservation, and
row/column move and duplication semantics. The Tiptap node view and React menu
portal are rendering adapters over that module; they must not establish
parallel document listeners, hover timers, geometry models, or command paths.
The table's outer frame selects its table node and shows the shared block
outline; clicking a cell remains the canonical path back to cell editing.

## Calendar-linked relationships

Calendar-linked note creation atomically stores provider snapshots and resolves canonical people, companies, and associations.

Calendar provider adapters also return a normalized attendee snapshot for every
event: canonical lowercase email, display name, organizer/self flags, and
response status. Repeated iCalendar `ATTENDEE` properties must remain distinct
through parsing before normalization. Creating a calendar-linked note is one
Convex transaction that stores the immutable event/attendee snapshot, resolves
workspace-scoped people by email, resolves companies by non-personal business
email domain, and creates the note-to-person and note-to-company associations.
[[convex/peopleDomain.ts]] owns Person identity reuse and retirement. Calendar
ingestion records the first `calendarDiscoveredAt` timestamp, retaining that
Person for future meeting guest selection independently of notes. Note-only
People have no calendar discovery timestamp; later calendar ingestion promotes
the same identity, and subsequent note creation never clears that provenance.
`companyDomain` owns canonical Company creation, domain-aware search, and
orphan cleanup. The domain remains the stable identity and secondary label;
until a canonical company name is available, presentation uses a
public-suffix-aware registrable-domain fallback and searches both that label
and the full domain. Note relationships own atomic association persistence,
while meeting search owns result composition.
The authenticated `/people` and `/companies` directories are workspace-scoped
read models of meeting history: only identities with at least one non-trashed
note association appear. [[convex/relationshipDirectory.ts]] owns authorized
paginated reads, name/email and name/domain substring matching, and indexed
active-association checks. Companies come only from canonical note-linked
Companies; calendar-only People do not produce directory Companies.
[[convex/relationshipDirectoryModel.ts]] owns their shared row contract and
100-result selection. Queries paginate source records before filtering, preserve
native continuation/split metadata, and can return an empty page that still has
more source records. There is no fixed workspace scan prefix.
[[apps/web/src/components/relationships/use-relationship-directory.ts]] drains
those reactive pages behind the existing directory presentation. People stop
once the source is exhausted or more than 100 matching rows are known; Companies
finish their source before global display-name ordering.
Substring search can require scanning the workspace across many bounded pages;
Company ordering requires finishing that scan rather than ranking a partial
prefix. Only actual matching overflow produces the existing refine-search hint.
The last completed result stays visible during a search refresh only within the
same workspace and directory kind, and incomplete scans never produce a false
empty state. Directory rows remain informational until dedicated relationship
detail routes own note-history navigation. [[convex/people.ts]]
Archiving mirrors state onto those associations for indexed reads; permanent
deletion removes the associations, note-only People with no remaining note
associations, and orphaned Companies. Calendar-discovered People survive, so
the Calendar guest picker retains them independently of directory membership. Person
retirement runs in the same transaction as note relationship removal.
An invalid attendee or an event above the supported attendee bound rejects the
whole note creation instead of persisting a partial relationship snapshot.

## File storage and document saves

Convex File Storage owns note image and attachment bytes, and every save validates one canonical document before synchronizing references and revisions.

Convex File Storage is the sole owner of note image and file bytes. `noteImages` binds
each blob to its server-derived owner, workspace, and note; current documents
and retained `noteRevisions` hold explicit `noteImageReferences`. Every note
save enters through `convex/noteDocument.ts`, which parses and validates the
canonical document once, then supplies the same derived image references and
comment anchors to the transactional save. Malformed documents and invalid
table geometry fail before note state is changed. Every save validates image
and file ownership and synchronizes their current reference sets, revision
creation and pruning synchronize revision-aware references, and permanent note
retirement removes all remaining bytes. An uploaded image that never reaches a
saved document is removed by its scheduled one-hour pending-upload cleanup;
manual file uploads use the same pending-reference retirement rule.

Creating a note from an assistant response is one `noteFromChat.create`
transaction. It validates the owned stored assistant message, creates the
canonical note document, and copies that message's `chatAttachmentReferences`
into `noteAttachmentReferences` and appends their `noteFile` nodes to the note
document. `noteAttachmentDocumentReferences` tracks current and retained
revision ownership. Both chat and note records point to the same immutable
Convex `storageId`; signed URLs are derived only for an authorized download.
Removing either the chat or note releases only its reference, and the shared
blob is deleted after the final chat or note reference retires.

## Comment loading

Note comment indicators use an indexed existence query, while thread summaries and comment bodies load only while the discussion sheet is open.

[[convex/noteComments.ts]] scopes the header indicator to the first owned thread
for the note. [[apps/web/src/components/note/use-note-comment-panel.ts]] owns the
thread-list subscription, view filter, pin preference, and page selection. The
controller owns the pending-selection contract and stores either a thread or a
new-comment range in one selection mode; closing the panel clears that mode. It
derives the active selection from the subscribed threads, so a deleted or
filtered thread cannot leave an active editor marker. Panel interaction state
uses the shared scoped-state lifecycle in
[[apps/web/src/hooks/use-seeded-form-state.ts]] and resets when the note or
viewport mode changes. [[apps/web/src/components/note/note-comments-sheet.tsx]]
receives the list and owns expanded-thread reads and local detail/composer state.
Both subscriptions skip while the discussion surface is closed, so editor
navigation does not subscribe to hidden comment data. Removing an anchor in the
live editor clears its selection from the editor update event.

The active note catalog is one cursor-paginated metadata subscription shared by
the sidebar, collection views, chat source picker, and automation picker.
[[apps/web/src/app/authenticated-app-shell.tsx]] loads 30 recent rows initially,
derives public notes from the loaded pages, and exposes explicit load-more
controls instead of issuing duplicate catalog queries or imposing a fixed
workspace ceiling. Opening a note still reads exactly one canonical document,
while workspace-wide content lookup remains owned by the indexed server search
path rather than the loaded renderer pages.

## Version history loading

Version history lists bounded revision metadata and loads one document body for the selected version.

[[convex/noteVersions.ts]] returns only revision identity, title, author, and timestamp
from `noteVersions.list`. The dialog reuses the already-open current document and
calls `noteVersions.get` only when a historical revision is selected. Revision bodies
never travel with the history list, and the selected-body query verifies that
the revision belongs to the owned workspace and note before returning content.
`noteRevisions` rows hold metadata only; bodies live in `noteRevisionContents`
behind [[convex/noteRevisionContent.ts]], so autosave's revision-interval check,
pruning, and the history list never load document bodies.

## Transcript-driven generation

Transcript language and content remain authoritative through initial generation and template rewrites, committed through the document session.

Each transcript session stores the live transcription language selected when
capture starts. Explicit languages are reused for initial note generation and
every later template rewrite; Auto-detect remains unpinned and lets the model
follow the stored transcript. Template application also treats that transcript
as the authoritative source for language and facts, so template changes do not
compound a previous generated rewrite. The complete rewrite is structurally
validated before note content is emitted. Generated content and its template
slug are then committed in one `notes.save` mutation, so a failed generation or
save leaves the existing note and template selection intact. Renderer generation
and template rewrites enter that mutation through the same note document session
as autosave; commit metadata carries the template slug so one serializer owns
ordering for every document write. Note UI code must not bypass the document
session with a competing direct save.

### Structured rewrites and external replacement

Template rewrites, transcript enhancement, and version restore cannot race local edits or land on another note.

A newer document that supersedes an unsaved metadata-bearing request inherits
its commit metadata, and `saveNow` resolves only once a request covering its
document has been saved. `saveNow` accepts the target note id and rejects when
the session has moved to another note.
[[apps/web/src/components/note/use-note-structured-rewrite.ts#useNoteStructuredRewrite]]
runs one structured rewrite at a time behind a synchronous guard; the run keeps
the editor read-only and autosave paused, and navigating away abandons it so
the result is never committed. Version restore calls `prepareNoteForRemoteReplace` in
[[apps/web/src/lib/note-document-session.ts]], which suspends every open editor
of that note (dropping pending saves and drafts, awaiting in-flight writes)
before the restore mutation and rehydrates from the restored document after.

## Project description generation

Project description context is bounded, project-scoped, authorization-aware, and selected from either notes or the previous description.

Project description generation reads its note context through the
project-scoped `projectDescriptions.getContext` query. The query uses the
project note index to return at most 20 non-archived notes ordered by most recent
update, so context selection is independent of the workspace note-list limit.
If a project disappears while that reactive query is being invalidated, it
returns empty context after workspace authorization instead of surfacing an
expected teardown error; project mutations continue to fail closed when the
project is missing.
When note context exists, it is the authoritative description source and the
previous description is omitted; without notes, the previous description is
used as the rewrite source. Requests without either source are rejected before
model generation.

## Comment composer

Comment creation, replies, and edits share a compact input group with emoji insertion and an up-arrow send control.

[[apps/web/src/components/note/note-comment-composer-field.tsx]] keeps reply
textareas growing within the panel. Short drafts keep inline controls; wrapped
drafts use the full text width and place controls below. A hidden compact-width
text measure keeps that layout stable across typing and panel resizing. Edits
retain a single-line input. The shared lazy picker in
[[apps/web/src/components/emoji-picker/emoji-picker-entry.tsx]] inserts Unicode
at the current selection and returns focus to the draft. Enter submits only a
nonempty draft, Shift+Enter preserves multiline replies, and IME composition
never submits. Empty send controls stay mounted and use `aria-disabled` without
dimming the whole input group; the send icon never changes while a mutation is
in flight.

Sends are optimistic. [[apps/web/src/components/note/note-comments-sheet.tsx]]
clears the composer (or leaves edit mode) synchronously, so a repeated Enter or
click has nothing to send, and
[[apps/web/src/components/note/note-comments-optimistic.ts]] writes the new
thread, reply, or edit into the cached `listThreads` and `getThread` queries.
Optimistic documents carry `optimistic:` ids that never reach the server: they
are not opened, prefetched, or given action menus. A new thread is placed in
the list at its tracked selection, then receives its comment mark and becomes
active once the server returns the real id, unless the user has since opened
another thread or selection. On failure Convex rolls the cache back, the
unsent text returns to its composer or edit when the user has not moved on,
and an error toast is shown.
