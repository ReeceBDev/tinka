# Tinka board protocol

Tinka is a review surface. An experiment belongs to the product it is exploring, not to this review app. The app reads a board manifest and files; an experiment must remain runnable without the Tinka server, browser messages, or a host SDK.

## Schema 2 workspace

Schema 2 separates canonical items from board placements. It is explicitly enabled through `workspace init --apply` or `workspace migrate --apply`; merely installing the app does not convert a project. The metadata directory is `config.workspaceRoot` or `boardsRoot/.tinka`. Resource files remain outside that metadata and outside the replaceable app. Node 22+, ordinary JSON and files are sufficient; no SDK, dependency install, global registry or master process is required.

### Initialize, migrate and recover

```sh
node /absolute/app/cli.mjs workspace migrate --config /absolute/config.json --dry-run
node /absolute/app/cli.mjs workspace migrate --config /absolute/config.json --apply
node /absolute/app/cli.mjs workspace show --config /absolute/config.json
```

Dry-run is the default; only `--apply` writes. `workspace init` is an alias that also initializes a project with zero legacy boards. Back up the external boards, complete workspace metadata and resource folders before applying. Conversion retains original manifests, files, review notes and build history, including orphan feedback and revision lineage. It preserves legacy board IDs and records original round/concept keys on migrated items. Repeated conversion is safe and does not create duplicate migrated identities. Inspect the migration report before accepting it. After conversion, the canonical store owns organization, revisions, build state and feedback. Original board manifests, notes and AGENTS guides are preserved historical sources; editing them does not update migrated metadata. Detect the enabled workspace with GET `/api/workspace` or `workspace show`, then follow this schema 2 contract even when an older board guide says to edit rounds or notes directly. Prototype HTML/assets remain live editable resources.

CLI and HTTP share a locked transaction store, journal recovery and revision checks. Reopening the store rolls an interrupted journal forward after lock ownership is established. A lock is reclaimed automatically only when its recorded owner is provably dead; a crash while the owner metadata was being written still records the owner, in the name of the unfinished file. A lock folder with nothing in it, unverifiable ownership, or an orphan recovery guard fails closed with 409 instead of breaking a lock after a timeout. Stop and verify all server/CLI writers for this workspace before manual recovery; inspect and archive or rename only the orphan lock/guard metadata, preserving the complete workspace and `pending.json`, then reopen to apply the journal. This is redo recovery, not a guarantee against every crash or power-loss scenario. Back up and restore the complete metadata directory, rather than selected JSON files. For rollback to the unchanged legacy folders, stop only this instance, move the metadata directory to a recoverable archive outside its configured workspaceRoot, and restart. Graph-only items and later canonical feedback reappear when that metadata archive is restored. App replacement and data conversion are separate actions.

### Items, resources and children

An item has a stable `id`, `title`, `description`, optional `content`, optional `preview`, `revisions`, `review:{note,star,updatedAt}`, and `build:{state,message,updatedAt}`. It can have a `childBoardId` as well as content. Boards have an `ownerItemId`, `placements`, `reviewOrder`, `rounds`, `decorations` and optional `background`. A placement has `id,itemId,x,y,width,height,z`; archive/removal timestamps are local to it. Canonical archive/delete timestamps affect the item across references. Dates and original legacy records remain available for inspection.

Run operations from an agent with JSON or a file:

```sh
node /absolute/app/cli.mjs workspace op --config /absolute/config.json \
  --json '{"type":"createBoard","id":"ideas","title":"Ideas"}'
node /absolute/app/cli.mjs workspace op --config /absolute/config.json \
  --json '{"type":"createItem","boardId":"ideas","item":{"id":"opening-idea","title":"A better opening"}}'
node /absolute/app/cli.mjs workspace op --config /absolute/config.json --file /absolute/operation.json
```

Register named roots with `updateWorkspace`. Paths are relative to the workspace metadata directory, so projects can retain their existing folders. For example, if the metadata is `design/boards/.tinka` and the payload folder is `design/boards/experiments`, the registration is:

```json
{"type":"updateWorkspace","patch":{"resourceRoots":{"experiments":{"path":"../experiments"}}}}
```

An HTML item references its canonical entry point; ordinary relative assets resolve under the same named root:

```json
{"type":"createItem","boardId":"ideas","item":{"title":"Quiet opening","content":{"kind":"html","resource":{"rootId":"experiments","path":"quiet/index.html"}},"preview":{"resource":{"rootId":"experiments","path":"quiet/preview.png"}}}}
```

Other local kinds are `image`, `video`, `audio`, `pdf`, `markdown` and `file`. Inline notes use `{"kind":"note","text":"The thought to retain."}` or `text`. A title-only idea needs no image or content. File payloads never go into board JSON. Named-root serving rejects dotfiles, unsafe paths and symlink escapes and supports byte ranges for media. Declare only the project folders intended for this workspace.

Folders are registered with the Tinka command (`workspace op`, or `tools call workspace.update`). A web request that adds, changes or replaces one, through `/api/operations` or `/api/tools/call`, gets 403 with the command to use; `homeBoardIds` and `homeLayout` save over the web as before. An import still adds the project's own `imports` folder, and a migration its `legacy` boards folder.

An external document can open separately:

```json
{"type":"createItem","boardId":"ideas","item":{"title":"Research document","content":{"kind":"url","url":"https://example.org/document","openMode":"external"}}}
```

A local server may retain a screenshot and declarative start instructions:

```json
{"type":"createItem","boardId":"ideas","item":{"title":"Interactive prototype","content":{"kind":"html","url":"http://127.0.0.1:5173/","openMode":"preview","startInstructions":"In the prototype folder run its documented development command, then retry."},"preview":{"resource":{"rootId":"experiments","path":"prototype/preview.png"}}}}
```

The independently managed app owns startup, shutdown and hot updates. Tinka supplies a representation, instructions and retry/open actions when it is offline; it never executes instructions or fetches arbitrary URLs server-side. Embedding may depend on the target server's headers; external opening remains available. Each experiment retains its own README, assets and run instructions and can run without Tinka.

Attach children to an existing item with `{"type":"createBoard","itemId":"opening-idea","title":"Opening details","parentBoardId":"ideas"}`. The item keeps its content while gaining a Board view. Creating a board without `parentBoardId` adds it to home. Board containment is a directed acyclic graph; references that create a cycle fail.

#### HTML file version stacks

Create a schema 2 item from any version of a local HTML file using the ordinary
`createItem` operation with a named-root resource. For example, with the
`experiments` root registered and `quiet/opening-v01.html` saved there, run:

```sh
node /absolute/app/cli.mjs workspace op --config /absolute/config.json \
  --json '{"type":"createItem","boardId":"ideas","item":{"id":"quiet-opening","title":"Quiet opening","content":{"kind":"html","resource":{"rootId":"experiments","path":"quiet/opening-v01.html"}}}}'
```

Tinka discovers regular HTML files with the same stem in the same directory of
that named root. Stem and extension must match exactly. Put lowercase `-v` and a
positive safe integer in decimal digits immediately before `.html`.
Use one filename per version number. The highest number is the default, so
`opening-v10.html` follows `opening-v2.html` regardless of their modification
times. Each date comes from the corresponding file's modification time. Relative
assets continue to resolve from the HTML file under its named root.

Discovery scans one directory and returns the canonical item without a stack
if the directory exceeds 4,096 entries or the family exceeds 128 matching
regular files. When filenames such as `opening-v02.html` and `opening-v2.html`
share a number, Tinka uses the attached file if it is one of them and otherwise
omits that number from the stack.

Save `quiet/opening-v02.html` alongside the first file to add a new version to
this item. Keep the original file and any assets it needs for review. Discovery
reads the files on disk without a workspace operation. A `createItem` call with
a new ID creates a separate item. Use `reference` to place this same item on
another board. Manual revisions and legacy board revisions keep their existing
authoring routes.

Targeted board and item reads can add a derived
`versionStack:{defaultId,versions:[{id,name,version,modifiedAt,content}]}` to the
item. Entries are in ascending numeric order. `modifiedAt` is an ISO timestamp,
and each entry's `content.resource` points to that exact file. `versionStack`
is response data. The stored item's `content.resource` still points to the
originally registered path.

### Organization and review

`reference` adds placements for the same canonical items; notes, stars and build state are shared. `move` changes memberships without moving files. Use `sourceBoardId` plus `placementIds`, or `itemIds`; supply `targetBoardId` or `newBoard:{title,parentBoardId?,id?}`. To create a child board around selected placements, set `newBoard.parentBoardId` to `sourceBoardId`. Board creation, owner placement and move/reference commit in one revision, with source geometry retained inside the new board. With no target, only board-owner items can move/reference onto home. Moving a board owner into another board removes its home membership; referencing it keeps home membership.

```json
{"type":"reference","sourceBoardId":"ideas","placementIds":["PLACEMENT_ID"],"targetBoardId":"shortlist"}
```

```json
{"type":"move","sourceBoardId":"ideas","placementIds":["PLACEMENT_ID"],"newBoard":{"title":"Next round"}}
```

`duplicate` takes `itemId` and optional `targetBoardId` and creates an independent canonical item pointing at the same files. A board duplicate copies its arrangement while retaining references to its children. `archive` takes `boardId,placementIds,archived`; `archiveItem` takes `itemIds,archived`. `remove` detaches placements. `deleteItem` marks canonical items deleted across placements. None deletes resource files. Restore archives with `archived:false`; removal/deletion remains recoverable in metadata backups/history and the resource payload remains intact.

### Board keyboard commands

Cmd/Ctrl-G groups selected Canvas objects or ungroups a single selected group.
The selection and drawing toolbars offer the same actions.

Cmd/Ctrl-D duplicates selected valid rendered Tinkas on the current board through
one existing pastePlacements transaction. Copies have independent identities and
retain relative arrangement, size, appearance, review data and shared resource
files, offset by 32 board units in each direction. A copied collection retains
its layout and references its existing children. Copies become selected and visible.
Each command records one existing receipt labelled Duplicate for whole-group
undo/redo. The native clipboard remains unchanged. Confirmed success cancels only
the pending Cut captured before the command, allowing the next Cmd/Ctrl-Z to undo
duplication; failure or a newer cross-tab Cut leaves that intent intact.

Cmd/Ctrl-A selects all valid rendered placements under the current filters. Enter
opens one selected Tinka through its existing open action. Cmd/Ctrl-K or slash opens Navigator and focuses project search; Cmd/Ctrl-I opens the Inspector. F fits the selection, then the Canvas, on release; while a selection box is released, F held fits the placements it selected (as Fit selection; nothing selected leaves the view) and Z held zooms to the box itself (Fit selection's margin, beyond 125% when the box is small); boxes under 24 screen pixels are clicks, and a bare Z otherwise does nothing; Shift-1 fits the Canvas, Shift-2 fits the selection and Shift-0 zooms to 100% (matched by physical key); M shows or hides the board map. Option-Left/Right on macOS (Control-Left/Right on Windows and Linux) select the previous/next Tinka in the opened Tinka's step order and bring it into view; with nothing selected they continue from the Tinka last opened, viewed, stepped to or selected alone on that board (browser-session only). Shift-, Cmd- or Ctrl-click toggles one Tinka's selection. Question mark or Inspector → Keyboard
shortcuts opens a concise key guide. Native editing fields, readers, dialogs,
iframe focus, held key repeat, gestures and pending writes/history block these
commands. Browser defaults are prevented only when a command is handled.

### Deferred cut and paste

Native Cut marks the active selection without changing graph metadata. Paste on
another board uses the existing `move` transaction, retaining canonical item IDs,
current content, review, resource references and child boards. Arrangement,
dimensions and presentation travel together; destination placement IDs are fresh,
as with other moves. The signed two-board movement receipt restores the original
source placement IDs on undo and the same destination IDs on redo.

A deferred move can supply the optional pair `expectedSourcePlacements` and
`expectedSourceReviewOrder`. These require `sourceBoardId`, `placementIds` and an
existing, distinct `targetBoardId`, with no `itemIds` or `newBoard`.
`expectedSourcePlacements` contains the complete active placement snapshots in
`placementIds` order. `expectedSourceReviewOrder` is the source board's review
order filtered to those IDs. Submit IDs in that filtered order to retain their
review order at the destination. Malformed or unpaired preconditions return 400.
The transaction compares the complete selected placements and filtered order
before changing either board; changed membership, geometry, presentation or
selected order returns 409. Archived source/destination owners or selected
items/placements, and deleted selected items, also reject. Missing boards return
404. Unrelated placement edits and newer canonical content/review/title/children
remain independent. Omitting both fields retains ordinary `move` behavior.

The browser authenticates a cut through an active intent scoped to this browser
profile and workspace, matching the exact native clipboard envelope. Cuts work
across navigation and tabs in that profile. A successful transfer consumes the
intent, including after undo; paste cannot clone or repeat it. Escape, a new copy
or a new cut cancels/replaces the pending intent without removing originals.
Pasting on the source board leaves the cut pending and requests another board.
Unsupported, cancelled or stale cut data never falls back to a copy or a hidden
selection. Failed paste leaves graph data intact. An uncertain response retries
the exact frozen move payload with the same `operationId`, using the existing
idempotence window; source preconditions reject an aged-out duplicate transfer.

`pastePlacements` takes `targetBoardId`, `targetPosition:{x,y}` and a copy-time
`clipboard` snapshot. Clipboard version 1 is
`{version:1,workspaceId,placements,items,boards,reviewOrder?,decorations?,groups?}`.
`workspaceId` is the durable graph identity, `placements` is an array of unique active saved
placements, `items` is the matching canonical-item map keyed by their original
IDs, and `boards` contains only the child-board snapshots owned by those items.
Optional `reviewOrder` contains every selected placement ID exactly once; absent
order follows the placements array. Config paths, resource-root locations and
runtime identities are unnecessary and are not part of the clipboard envelope.
Resource references use roots already registered in this workspace. Clipboard
data from another durable workspace, unknown envelope fields, invalid geometry,
missing resources/children or containment cycles reject the entire transaction.
The optional `decorations` array stores drawn elements picked at copy time. A
paste can have zero placements if it includes drawn elements. Optional `groups`
hold complete selected memberships. Drawn elements receive fresh IDs, and the
combined selection stays at the given offset. Copied containers and groups point
to the new members. Connectors attach to copied targets, and an uncopied target
becomes a free point at its copied position. Results add `decorationIds` when
drawn elements were copied. Mixed Paste and Duplicate each use one receipt.

Paste creates fresh canonical and placement IDs in one revision, retaining saved
content, review, resource references, dimensions, presentation, relative x/y and
relative z distances. `targetPosition` anchors the selected minimum x/y corner;
stacking begins above everything on the destination board (see Stacking order). Copies of the same selected
item share one new canonical identity. Originals remain unchanged, and the saved
snapshot remains usable after their source placements move. Archived selections
produce visible unarchived copies. Board copies retain their saved arrangement,
rounds, decorations and background, referencing their existing children; references
to another selected item point to that item's new copy. This is not recursive
graph duplication and copies no files. New child boards stay off Home. Results
are `{boardId,itemIds,placementIds}` with IDs in input placement order, including
repeated canonical IDs for aliases.

External text and URL pastes may synthesize a single complete canonical-item
snapshot and placement with temporary clipboard IDs, then use the same operation.
Text content accepts up to 2000000 characters through the operation API; the
HTTP JSON request remains limited to 1 MB, including encoded metadata. A client
should check serialized UTF-8 bytes before submitting. `preview.url` may hold a
credential-free HTTP(S) preview image URL; it is validated like `content.url`.
No resource file is created by a text or URL paste.

### Clipboard images and dropped files

The schema 2 browser can paste clipboard image files or drop PNG, JPEG, GIF,
WebP and PDF files onto the board. Editing fields and the reader retain their
ordinary clipboard behavior. Each batch creates independent items with local
resource content and panel placements. Images use their original bytes as the
preview; PDF cards and collection covers use the browser's first-page PDF viewer
when available, with a filename/open fallback. No thumbnail converter or runtime
package is required. A browser without a PDF viewer can still open the original.

POST `/api/imports` accepts `multipart/form-data`, with one text field `metadata`
containing JSON and repeated file fields named `files` in placement order:

```json
{"workspaceId":"DURABLE_GRAPH_ID","targetBoardId":"ideas","targetPosition":{"x":100,"y":120},"expectedRevision":12,"operationId":"UUID","placements":[{"x":0,"y":0,"width":320,"height":260}]}
```

`workspaceId` is the durable ID returned by GET `/api/workspace`; the required
`x-tinka-workspace` header is the separate runtime config identity. Host, origin
and live-config checks match the ordinary write API. `expectedRevision` and a
stable `operationId` are required. Retry the same batch with its original ID after
an uncertain response; a successful retry returns the original result and receipt
within the shared 64-operation idempotence window. Conflicting ID reuse rejects.
File digests, names, geometry and target are part of retry identity; byte buffers
are never stored in metadata or history. `importFiles` is internal to this route
and cannot be submitted through the ordinary operation endpoint or CLI.

POST `/api/documents` takes the same JSON fields as import metadata without `placements`, plus optional `title`, `text` (Markdown, at most 900,000 bytes), `width` and `height`, and creates one Markdown document item in the same transaction and receipt. PUT `/api/documents/ITEM_ID` with `{"text":"…","baseRevision":"sha256:…"}` replaces the bytes of that item's local Markdown resource file. The file, after links are resolved, must end in `.md` or `.markdown`; any other gets 403 and stays as it is, though it can still be shown. `baseRevision` is optional: `sha256:` plus the lowercase hex SHA-256 of the exact file bytes the editor loaded (the same form as an anchor's `sourceRevision`); if it differs from the current file the response is 409 `{error,currentRevision}` and nothing is written. Success returns `{itemId,resource,bytes,revision,reanchored}` with the new file hash, after re-anchoring that item's highlights and text-anchored threads (rule below) in one metadata transaction that is skipped when nothing moves. Both use the ordinary write guards and `x-tinka-workspace` header.

Imports accept 1–20 nonempty files, at most **20 MiB per file** and **50 MiB total**.
The multipart request allows 128 KiB additional envelope overhead and metadata
is limited to 16 KiB. Unknown fields, unsupported byte signatures, malformed
geometry, or any failed file validation reject the entire batch. Filename
extensions and claimed MIME types do not determine content kind. Supported
formats are identified from their binary headers/structure; this is not a full
media decoder. SVG, HTML and other file types are rejected. The ordinary JSON
write endpoints keep their **1 MB** limit.

Optional `placements` must contain one `{x,y,width,height}` per file. The x/y
values are offsets from `targetPosition`, finite and within ±10000000, including
resulting coordinates; width/height are finite from 40 to 10000. Without hints,
the server uses a four-column layout, 320-wide image/PDF panels, image height 240
and PDF height 438. The client may supply aspect-aware image sizes instead.

Original bytes are retained in `boardsRoot/imports/BATCH/ORDINAL-SAFE-NAME.EXT`,
outside the replaceable app and workspace metadata. BATCH derives from durable
workspace and operation IDs. Extensions come from detected bytes; names are
sanitized and ordinal-prefixed, and original files are never overwritten. Import
paths reject pre-existing symlinks and unsafe directories. The named resource
root is registered relative to `workspaceRoot` in the same locked metadata
transaction as all created placements. An existing root pointing at that folder
is reused; a conflicting `imports` root is rejected rather than replaced. Keep
the complete `imports` folder with the project's other durable resource folders.

The response is `{revision,result:{boardId,itemIds,placementIds,resources},history}`.
There is one revision and one signed movement-history receipt for the entire
batch. Undo detaches its placements; redo restores their identities and geometry.
Original files and canonical review edits remain available. All metadata and
file validation completes before new payload writes. Files already preserved
are retained even after cancellation, I/O failure, or an interrupted metadata
commit; such an interruption can leave unreferenced originals for manual recovery.
Cancellation is honored before commit where possible. A disconnect after commit
does not roll back saved cards; retry with the same operation ID to resolve an
uncertain outcome. File removal is never part of import, undo or recovery.

Canvas also submits `move` when a dragged placement is released inside a valid,
visible board card. An outline and “Move into…” hint identify the destination;
ordinary card overlap is still freeform arrangement. The existing selection
toolbar’s Move… action provides a keyboard alternative. A successful drop
refreshes the automatic collection cover without creating a new item or preview.
The resolved Parent header link is also a drop destination; multiple parents
require an existing valid entry context or a unique parent. Dropping there keeps
the current board open and places the item in a clear spot beside its containing
board. Holding a direct visible collection-cover tile for 450 ms lifts that child
as a labelled proxy. Immediate movement instead drags the collection. A lifted
child can move from its collection to the current canvas, another board or the
resolved parent. Release without movement, return to its source collection,
Escape, cancellation, loss of focus or a second pointer makes no mutation.

For moved source placements and an existing `targetBoardId`, `move` may include
`targetPosition:{x,y}`. Both coordinates must be finite numbers within ±10000000.
The position is the group’s minimum x/y corner; every placement retains its source
offset from that corner, dimensions and presentation. Membership and destination
geometry commit together in one revision, with the source stacking order retained
above existing destination placements. Result placement IDs follow the input order,
including separate placements referencing the same canonical item. References and
new-board moves omit this option. Single-placement behavior is unchanged, and
Canvas cover-child pull-outs use the logical release point as that top-left corner.

`translatePlacements` takes `boardId,placementIds,dx,dy`. It validates all unique
active source placements, finite dx/dy within ±10000000 and supported resulting
coordinates, then moves the entire selection by that delta in one revision. Optional
`decorationIds` (unique drawn elements on that board) move in the same revision, with
free arrow ends shifted and attached ends left to follow their targets; with them,
`placementIds` may be empty, and the history receipt restores both. Without
`decorationIds` the operation and its result are unchanged.

`duplicateOccurrences` takes `boardId,placementIds,decorationIds,dx,dy` for at
least one active placement or drawn element on that board. It adds fresh placement
IDs for the same canonical items at the given offset, retaining size and presentation.
Drawn elements get fresh IDs and retain their text and style. Copied connectors
reattach to the copies of selected targets, or keep a translated free point for
any uncopied target. A selected container includes its contents. The whole group
returns `{boardId,placementIds,decorationIds}` and one movement receipt; no item,
child board, or file is copied. Canvas uses it for an Option/Alt drag, latched at
pointerdown; Escape or release outside the canvas adds nothing.

`arrangePlacements` takes `boardId` and `placements` and/or `decorations`, each a list
of `{id,x,y}` with unique ids on that board and finite x/y within ±10000000 (at least
one entry in all). It sets those positions in one revision, leaving sizes, z order and
canonical items unchanged; a drawn element's free arrow ends move by its own delta while
attached ends follow their targets. It returns `{boardId,placementIds,decorationIds}` and
one history receipt. Browser Align, Distribute and Tidy into grid each submit one. Sizes,
presentation, z order and canonical items stay unchanged. An invalid/missing ID,
coordinate overflow or revision conflict rejects the entire operation.

Successful `remove` (with optional `decorationIds`, which deletes those drawn elements in the same revision and adds `decorationIds` to its result), `pastePlacements`, geometry `updatePlacement`, `translatePlacements`, `arrangePlacements`, any `updateDecoration`, `createDecoration`, `removeDecoration`, `updateBoard` with `decorations`, and `move` operations
from source placements into an existing board also return an opaque, signed
top-level `history` receipt beside `revision` and `result`. A geometry patch can
include presentation changes; presentation-only patches and unchanged arrangements
do not return receipts. A decoration receipt restores the moved decoration and any arrow
whose fallback point the move froze; its board's placements are not recorded. New-board creation, home-only moves, references, canonical
deletion and canonical item edits are outside movement history. A decoration receipt holds only the drawn elements that changed (a created one is absent before, a removed one absent after), so restoring it re-adds, removes or reverts exactly those.

Submit `{"type":"restoreMovement","history":RECEIPT}` to undo that movement.
The operation accepts the usual `expectedRevision` and `operationId`, puts back
what that step changed in one transaction, and returns a reciprocal `history` receipt
for redo, which records what this undo really changed. When nobody else wrote in
between, IDs, geometry, presentation and review order are exactly as before the step,
and so is the array order, except after a whole-list save that reordered the list; "Undo beside other people's work" below says what happens otherwise.
A step that can't be applied, now or later, is refused with `code:"UNDO_REFUSED"`: the
page drops it from its list, says which step and why (“Move item” was not undone,
because it has been changed again since), and the next Undo takes the one before it.
`WORKSPACE_REVISION_CHANGED` only means somebody saved in between: the page sends the
same request again, with the same `operationId`, for about a second. A request without an
answer keeps its `operationId` too, also over a reload, so the next Undo learns from the
server's replay that it was saved, and Redo keeps its receipt. Once the server has
forgotten that request (it remembers 64), the page says that it is not certain.
Existing-board moves also restore any home membership/order they changed.
Removing selected placements is one atomic history step; undo restores their exact
IDs, geometry, presentation and review order, while other references, current
canonical notes/stars, children and resources remain intact. Delete or Backspace
removes the current rendered selection immediately outside editing fields, readers,
dialogs, previews and active gestures/writes. Holding the key makes one request.
The toolbar keeps its confirmation and produces the same undoable operation. A
successful removal cancels only the pending cut intent captured before its request,
so the next Cmd/Ctrl-Z can restore the removed placements. A rejected removal
retains that cut intent.
Undoing a paste detaches its new placements; redo restores those exact IDs and
arrangement. Copied canonical data and child boards remain available privately, a later
star survives, and undone child boards do not appear on Home. Until 1.25 a later note or
comment went out of sight with the card; since 1.26 it refuses the undo, with "Somebody
has written a note on it since." or the same for a comment, unless the item is in sight
elsewhere. Deleting the card itself still works.
Receipts contain only the affected things as they were and as the step left them;
they do not restore canonical items, notes, stars, content or resource files.
Normal geometry and containment-cycle validation still applies.

#### Canvas groups

A board can store `groups:[{id,placementIds,decorationIds}]`. Each group has at
least two top-level objects on that board, and each member belongs to one group.
A container can be a member and carries its children through its layout.
Grouping changes membership only. Grouping a selection that includes existing
groups combines their membership into one flat group.

`board.group` runs `groupOccurrences {boardId,placementIds?,decorationIds?}`.
`board.ungroup` runs `ungroupOccurrences {boardId,groupId}`. Both return
`{boardId,groupId,placementIds,decorationIds}` with the affected member IDs
and support the same signed Undo/Redo history. Removals that leave fewer than two
members dissolve the group. An occurrence copy preserves grouping when it
copies every member. Moving every member of a placement-only group to another
board carries the group membership with the new placements.

#### Stacking order

Everything on a Canvas shares one stacking order: Tinka placements and drawn
elements alike (text, stickies, shapes, stickers, regions, containers and arrows).
A placement's `z` is its place in that order. A drawn element may store an optional
`z` in the same numeric space (finite, within ±10000000; `decoration.create` and
`decoration.update` accept it). A drawn element without `z` keeps the level it has
always had: plain regions and containers 0, text and shapes (stickies included) 1,
stickers and arrows 2. Higher values paint above lower ones; at equal values drawn
elements paint beneath placements, then in array order. Saved boards therefore look
exactly as before until something is restacked, and no migration is involved. A
container is always drawn directly beneath its lowest member. Pins, comment
markers, ports, drop markers, guides and dragged objects stay above all content; a
selected arrow or sticker is lifted while selected so its handles stay usable.
`public/stacking.js` is the shared rule for the store and the browser.

New objects land on top: `createItem` placements and `createDecoration` elements
without an explicit `z` go above everything, beneath any existing object that rests
on them. An object rests on another when more than half of it lies inside the
other and it is at most half the other's size; arrows and stickers never act as a
base. A colored region drawn around existing cards therefore goes under them.
Pasted, imported and duplicated copies keep their own relative order (paste keeps
relative `z` distances) and land on top of everything.

Selecting, editing text, recoloring, restyling, resizing, keyboard nudges and
`arrangePlacements` never change the order. A pointer drag may: `updatePlacement`
(with `x` or `y`), `translatePlacements` and `updateDecoration` accept
`restack:"drop"`, which the browser sends for drag drops. The moved objects (a
container brings its members) come forward only when the drop makes them overlap
something above them that they did not overlap before; arrows do not count as such
a neighbour. They then rise above everything except the objects resting on them,
which stay above them in their own order. A drop that creates no new overlap, such
as a small slip or a slide among the same neighbours, leaves the order alone. The
reorder is part of the move's revision and its one movement receipt, so Undo
restores position and order together.

`restackOccurrences` (`board.restack`) takes `boardId`, `placementIds` and/or
`decorationIds` (at least one) and `to:"front"|"back"`. It moves the selection to the
top or bottom of the order, keeping its relative order, and returns
`{boardId,placementIds,decorationIds}` with a movement receipt. On Canvas, `]` and
`[` (outside fields, dialogs and readers) and Bring to front / Send to back in a
tile's ⋯ menu, a shape's, region's or arrow's options panel and a drawing's More
menu (when it has one) run it on the current selection.

Receipts are bound to their durable workspace and authenticated using a private
key stored lazily in workspace metadata. Public workspace/board responses and
CLI workspace views omit this key. Receipts remain usable after the 64-operation idempotence window expires;
they are not a general workspace rollback API. Clients retain a bounded movement
history for the current tab session, including navigation between boards, clear
redo after a new movement, and consume reciprocal receipts only after success.

**Undo beside other people's work** (`lib/undo-step.mjs`). Only the fields that differ
between a receipt's `before` and `after` belong to the step. They are compared with the
board as it is now and put back; every other field, thing and list entry stays.

- A field somebody changed again (the same words, the same place of the same card)
  rejects the whole step with 409, and nothing is saved. So does an undo
  or redo that would take a thing off the board once anyone wrote in it, moved it,
  grouped it or put it in a container, or a group that a newer Tinka gave a name.
- For a card, "wrote in it" means its item: title, description, content, note and comments,
  and all of that on its own board. A star, a comment's status and a deleted comment do not
  count. Words written in the file of a document do not either: they stay in the file. The card may still go while the same item stands
  somewhere else that can be reached from Home (not archived, not on a deleted board).
- Review order, container children, group members and Home order are merged: entries the
  step added are taken out, entries it removed return behind their earlier neighbour, and
  its own reordering is reversed among the entries that are left.
- Things somebody deleted meanwhile stay deleted and the rest of the step still comes
  back. If nothing is left the answer is 409. A card moved between two boards must still be
  there at both ends.
- A container's size and its children's positions are worked out again, not compared. A
  thing that entered a container gets its old place back, unless somebody has since given
  it another place. A container that comes back takes its children in again, unless one
  of them was moved meanwhile.
- `z` and an attached arrow end's `fallback` return exactly when untouched and otherwise
  stay; they reject only when the step was purely a restack. An arrow that others attached
  to a thing the undo takes away gets a fallback at the point where it was. An arrow end
  that comes back to a thing that is gone by now gets one where it was before the step.

Receipts carry two optional fields for this: `before.ends` (where the attached ends of the
step's arrows were) and `after.written` with `after.at` (fingerprints of the words and notes
of the cards it brought in, and when that was). Without
them, in a receipt from an older app, such an arrow refuses and cards are not compared.
`hash` still covers all placements and the review order for older apps; this version no
longer compares it.

Dragging a selected Canvas card carries the valid selected placements currently
shown on that board. Each card keeps its offset; ordinary canvas drops submit one
`translatePlacements`, and board/Parent drops submit one `move` with group geometry.
Hit testing ignores all moving cards, while cycle exclusion combines every moved
item’s descendants. Any invalid destination rejects the whole drop. Unselected
card drags, resizing and deliberate cover-child holds remain single-placement
gestures. Cancellation or a rejected write restores all dragged cards and retains
selection and local review drafts. Success clears only the placements moved away.
While a card, drawn element or group is dragged, or a card or shape resized, its edges
and centres snap to other rendered objects within six screen pixels (or midway between
two neighbours in its row or column) and thin guide lines show the match; holding ⌘
(Ctrl off macOS) turns snapping off. Snapping changes only the submitted geometry.

In Canvas, primary mouse/pen dragging on empty space starts a selection rectangle
after six screen pixels. A positive intersection with a currently rendered card
selects that outer placement, including archived placements shown by the Archive
filter; cover children are not separate targets. Drawn elements (text, stickies, shapes,
arrows) are selected by positive intersection too, and a plain colored region only
when the box encloses it; cards and drawn elements then move, copy and delete as one
group. Plain gestures replace selection,
and Shift at pointerdown unions with the original selection. Empty plain click
clears selection; Shift empty click preserves it. Escape, pointer cancellation,
loss of capture/focus or a second pointer restores the original selection. The box
is clipped to the viewport and tracks pan/zoom without moving cards or reloading
their previews. Selection makes no metadata, geometry or review operation.

Unused region interiors are empty space for this gesture. The region label band
(at least 28 screen pixels at the top) and six screen pixels along its border
retain decoration move/edit behavior. Text/arrow decorations, card contents,
controls, editable text, menus and scrollbars do not start a selection box.
Touch retains background navigation, and Grid/reader/modal views are excluded.
Card outlines, selection circles and counts update directly; the toolbar keeps
its original visibility until completion, then local pan compensates its layout
change. Live metadata refresh defers until the gesture ends, preserving drafts.

New `createItem` placements default visual content (`html`, `image`, `video`,
`pdf`, `markdown`) or a saved preview image to `presentation:{mode:"panel"}`
(Full preview), width 720 and height 560. Title-only and other ideas default to
Compact card. Explicit presentation modes and geometry override those defaults;
an explicit Icon without geometry uses 218×112. CLI, named tools, HTTP and the
browser Add form share these creation defaults. This applies only to new items:
existing placements without presentation still render as Compact card, and
updates, references, moves and copies preserve saved appearance and geometry.
For detailed visual comparisons, supply the actual viewport and readable placement
size rather than squeezing a design into a 320-wide card. Leave 40–60 board units
between adjacent previews and check the saved layout at natural zoom.

`updatePlacement` patches `x,y,width,height,z,presentation`. Presentation is local to a placement: omit it or use `{"mode":"card"}` for the original card; use `{"mode":"icon"}` for a compact icon, or `{"mode":"panel","viewport":{"width":360,"height":650}}` to show a full HTML/image design viewport, fitted without cropping. Viewport dimensions are integers from 40 to 10000; the default is 1000×720. Placement width/height include the compact caption. For a 360×650 design at natural size, use width 388 and height 704 (14-unit host insets plus the 40-unit title row). Existing saved geometry is never enlarged; its complete viewport continues to fit without cropping. Canvas starts at 100% and scrolls naturally; Grid retains panel dimensions for comparison. The tile's ⋯ menu groups Open experiment, Handoff when available, Notes and Remove from board; Details…, right-click Details… or Cmd/Ctrl-I opens the nonmodal right-side Inspector with canonical notes, feedback, Full preview / Compact card / Icon appearance choices, paper swatches and readable created/edited dates. Appearance is placement-local. The optional `presentation.paper` is a hexadecimal color (`#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`); omission retains the default paper. When changing appearance, preserve existing `viewport` and `paper` values as appropriate: `updatePlacement` replaces the supplied presentation object. Canvas tiles resize at their selected edges and corners. Arrow keys resize a tile when its resize grip is focused. Exact geometry remains available through 'updatePlacement'. Full preview uses a supplied preview image when available, with the same uncropped sizing as an HTML fallback; the primary content and canonical identity stay unchanged. The same canonical item may have a card reference elsewhere; notes, stars, revisions and reader behavior stay shared. `createItem.placement` accepts the same presentation field. `updateBoard` patches `title,description,reviewOrder,decorations,background`; `reviewOrder` is the list of placement IDs Next and Previous follow. New placements are added at its end; while it still runs in the order of adding, nobody has set it and Next follows the board as seen (area by area, row by row); in Grid it follows this list as it is, like the Grid itself. To set one, send every placement ID; unknown IDs are dropped, and placements left out follow after it. Sending them in the order of adding (the order of `placements`) returns to following the board. `background.resource` is a named-root reference. Decorations are board-local presentation metadata. Text, region and line decorations retain `id,type,x,y,width,height,color,text`. A line may additionally set boolean `endArrow`, `flipX` and `flipY`: `endArrow:true` adds the arrowhead at its end, while the flips reverse the horizontal and vertical start/end orientation within its positive-size bounding box. A line may also set boolean `startArrow` (arrowhead at its start) and `dashed`, `route` (`straight`, `elbow` or `curved`) and `thickness` (`thin`, `medium` or `thick`); absence keeps a straight, medium, solid line. Text and region decorations may set `textSize` (`small`, `medium` or `large`) and `textAlign` (`left`, `center` or `right`); absence keeps their default size and alignment. Absent flags preserve ordinary lines. The Add menu offers Text, Colored region and Arrow, with direct on-board editing controls. Ordinary lines remain supported decoration metadata. `updateItem` changes title, description, content, preview, revisions or build metadata. An item may carry an optional short display `number` (for example `"07"`, at most 8 characters shown); migrated items keep their legacy concept number. When present it appears on the tile and continues inside: the reader title, the browser title and, for a board-owning item, the child board's top bar ("07 · Columns give way"). Tinka never invents numbers. Review is `{"type":"review","itemId":"opening-idea","patch":{"note":"Try a shorter introduction.","star":true}}`. `status --board BOARD ITEM_ID reserved|building|review|ready [MESSAGE]` also updates canonical build state; migrated `ROUND/CONCEPT` keys remain accepted.

A board-only item’s primary cover/title action opens its child board directly. An item with both content and children keeps the content action and an explicit Open board choice. Comparison-reader stepping remains available.

Selected placements on a nested board can be shown on an actual parent with
`{"type":"reference","sourceBoardId":"ROUND_ID","placementIds":["PLACEMENT_ID"],"targetBoardId":"PARENT_ID","featureOnParent":true}`.
The destination must currently contain the source board's active owner; selected
items and both boards must be active. This adds references atomically beside the
source board card in clear available space, retaining selected relative geometry,
sizes, viewport and paper. Parent placements record `presentation.featuredFrom`
as the source board ID and display a source link. The same item, note and star
are shared; source placements stay unchanged. Duplicate featuring of the same
item from that source to that parent rejects. The parent can rearrange or remove
its references without removing source work. Where the source board is available,
the source link indicates if the item no longer appears there; membership and
layout do not automatically synchronize. The feature operation returns the
standard signed movement receipt for undo/redo. The UI's **Show on parent…**
offers current parents; conflicts reject without partial changes. Existing board
geometry is never rearranged. Older Tinka versions may reject the new optional
`presentation.featuredFrom` field; keep a compatible app and complete backup.

Collection covers are derived at read time from up to four visible placements in review order, with a quiet remaining count for larger boards. Each derived cover may also carry an optional `layout` miniature: `{width,height,regions:[{x,y,width,height,color?,shape?,text}],tiles:[{id,itemId,title,x,y,width,height,z,mode,type,board,star?,state?,paper?,preview?}],omitted?}` with coordinates relative to the board's bounds. It is bounded to 60 tiles (largest first), 24 regions, 8 image previews and 4 live HTML previews per board, and remains response data only. Clients draw it as a miniature of the board (Home cards and board-tile windows) when its tiles stay legible at window size, and otherwise use the four-tile collage. Saved item preview images take priority, followed by local image content and local HTML fitted to the placement's complete viewport. Unsupported, unavailable and board-only children use title tiles; nested collections do not recursively embed their descendants. An explicit owner preview retains priority over the automatic cover. Composites retain their own primary content. Covers require no stored preview type, metadata write, migration or generated file and apply to existing collections after upgrade.

Local HTML cover thumbnails load from `/frames/items/ID/cover.html?v=REVISION`; the earlier `/api/items/ID/cover-thumbnail` path remains an alias. They use an inert sandbox with an opaque origin. The response adds a fixed script that posts `{tinkaCoverReady:ITEM_ID}` to the parent after load; the client keeps each cover frame invisible above its typed placeholder until that signal arrives, so blocked, failed or slow frames never show as blank cells. Local render scripts and styles can draw the design; parent access, storage, forms, nested frames, network APIs and remote assets are unavailable. Applications requiring those capabilities should supply a saved preview image. Relative local static assets are fingerprinted within their declared resource root with a bounded dependency walk (64 files, eight levels); content changes update the affected thumbnail while ordinary placement and review edits retain existing media documents.

Grid and Canvas use the same placements. Review order is separate from freeform geometry and remains suitable for comparison. Graph boards retain the comparison reader's previous/next stepping, revisions, notes/star, sizing, standalone opening and browser Back/Forward behavior. The compact header shows Home, an explicit parent return when applicable, one current title and the Navigator toggle on the left, with Find, Undo/Redo, the Inspector and + Add on the right. The board Inspector contains Grid/Canvas, the browser-local Dots/Grid/Plain background (Plain until chosen), starred and archive views, board details, export and help. The background preference is not board metadata; no schema field was added for it. A valid `?from=BOARD_ID` retains the entry parent; ambiguous parents without entry context open a chooser. An opened item keeps the board's header pattern and zoom pill: Home, ‹ its board, one current item title with a where-you-are path (closing on a press outside it or Escape), a ↓ Board chip when the item has a board, and a ‹ n / N › stepper fixed at the right end of the title row, and its own canvas zoom; the % menu holds window size, version, light, type size and standalone opening, and its Inspector holds item actions. Stepping replaces the browser history entry; opening, going up and going down add one. Search, starred and archive views operate on canonical items; a shared reference does not create another source of truth.

### Opened resource surface

HTML (graph and legacy items alike) opens in Fill: the frame takes the whole stage
below the header and file-version strip at 100%, less an open Notes or comment panel
and, above 720 px wide, the Inspector floating over its right edge, so the page lays
out at the real available size and scrolls natively, as its standalone link shows it.
It follows window and panel changes, and each Tinka or file version opens in Fill
again; a reload keeps the current view. Zoom on a filled page is the browser's ⌘+ / ⌘−,
from 25% to 500%: the page lays out at the window divided by the zoom and reflows, still
covering the window from its top left and scrolling natively to every edge; Actual size
returns it to 100%. Fit switches to the saved-size surface below, and Back returns to the
filled zoom; Fill (pill and % menu) returns at 100%. A local page with a zoom of its own
keeps ⌘/Ctrl-scroll and pinch by calling `preventDefault()` on them, as it would in a
browser tab; otherwise they zoom the opened page. The % menu's Window
**Saved size** shows that surface without zooming. A chosen Window size
(Compact, Standard, Wide, Custom) carries over while stepping, as before. Fill is a
browser view only: nothing is stored and no metadata changes.

On the saved-size surface HTML uses the placement's authored `presentation.viewport`
(1000×720 when omitted). An image uses its decoded natural dimensions, bounded to
16384 per side while keeping its aspect ratio; images, PDFs, documents and other
kinds have no Fill. Initial opening never magnifies past 100% and opens by kind and
shape, while explicit Fit width (⇧1) and Fit page (⇧2) scale to fill the stage width
or page (bounded only by the canvas zoom range, including past 100%; when initial
opening caps at 100% below an uncapped fit, neither fit is marked active, and ⇧0 zooms
to 100%). HTML,
Markdown, notes, text and links open at **Fit width**: the surface's width fills the
stage, and a surface taller than the stage starts at its top, with the rest a pan or
native scroll away. Images and other media open width first: at Fit width, unless
**Fit page** (the whole surface, centered) would show it at 75% or more of Fit width's
scale. A surface no wider than the stage opens at Fit page unless it is page-like and
tall (at least 2.5 times as tall as wide, and Fit page under half Fit width's scale).
So a document rendered to one long image, or a portrait photo, opens at its width;
landscape photos, slides, wide diagrams, phone screenshots and icons show whole; PDFs
and video take the stage's size, so both fits match. The pill's Fit button names the
fit in use and switches to the other one (F does the same; zoomed off a fit, it goes
back to it). The % menu offers Fit width (⇧1) and Fit page (⇧2) for every kind with
their zoom, marking the one in use. − and + stop on either fit as they pass it. A
chosen fit lasts until the next Tinka or version. A wheel or trackpad scroll that pans
the surface keeps to its main direction until it pauses; Shift-scroll and dragging
pan sideways, and a surface much wider than the stage scrolls freely. No item field
selects the fit; an HTML chart opens at its width like any page, and zooming out (−)
or Fit page shows all of it. Pan
clamps to the surface's bounds, with smaller content centered. There is no outer
card border or padding. The native header, conditional file-version strip,
Inspector, notes and floating view controls remain available.

Window Compact/Standard/Wide and custom corner resizing still reflow HTML.
Canvas zoom on the saved-size surface or another fixed Window size magnifies the
existing document without reloading it. A magnified window scrolls its page, then pans
the canvas once the page can go no further, so its top, bottom and sides stay in reach. Documents and
nonvisual representations retain native scrolling and responsive stage sizing.
An item/version switch refits; late image readiness preserves a view already
adjusted by the person. Tinka reads dimensions only from its own media wrapper,
not arbitrary embedded HTML or cross-origin apps. No content sizing message or
SDK is required. Standalone links and resource bytes are unchanged.

### Discoverable tools, discovery cache and annotations

`lib/tools.json` is the shipped catalog. CLI `tools list [--summary] [--json]`,
`tools describe NAME` and `tools call NAME --config PATH [--json JSON|--file PATH]`
expose the same named tools as GET `/api/tools` and POST `/api/tools/call`
`{name,arguments}`. The HTTP call uses ordinary JSON limits and runtime identity/
origin guards. files.import takes local paths through CLI only, opens regular
files with byte limits before reading, and uses the existing import transaction.
Browser file imports retain the multipart route. Existing operations remain.
A changing tool call's response adds `link`, the direct Tinka link to what it
added or changed (`/boards/BOARD/#items/PLACEMENT` for one Tinka, its own board's
link for an item that is only a board, the board for
board-level changes), plus `links` when it changed several; `revision` and
`result` are unchanged. `workspace op` adds the same; POST `/api/operations` does not.
Absolute tool links require a bounded matching health-identity check. When stopped
or a foreign listener occupies the remembered port, the committed result carries
`linkPath`/`linkPaths`, `startCommand` and `linkWarning` instead. Run startCommand
and append the relative path to its actual URL; do not repeat the mutation. Inbox
reads use the same check and return relative thread paths while unverified. So do
`workspace.search`, `workspace.recent`, `item.get` and `board.get`, whose results
carry `link` (or `linkPath`).

workspace.search accepts query, fields title/description, kind items/boards/all,
withinBoardId, recursive, createdAfter/Before, updatedAfter/Before, sort
title/createdAt/updatedAt, direction asc/desc, limit 1–100, cursor and explicit
includeArchived/includeDeleted/body flags. Dates are ISO date strings. Results
contain compact descriptions, stable IDs and links; direct locations are capped
at eight with a total count. Recursive traversal is iterative and deduplicated;
stable IDs break sort ties. Cursors bind query/workspace/revision and return 409
after change. body:true scans inline text/review notes only. GET `/api/search`
uses the same fields, comma-separated fields and true/false boolean parameters.

#### What changed last: `view:"list"`

`workspace.search {view:"list"}` and GET `/api/search?view=list` return one row per
board or Tinka (a board and its card are one row), newest change first. Options:
query, kind all/items/boards/here, boardId (the board being viewed; required for
`here`), group board, sort changedAt/title, direction, changedAfter, limit 1–100 and
cursor. Any other option is a 400. Things archived, deleted or on no board are left out.

Every word of the query must appear, in any order, in a name, description, place or
text drawn on a board, ignoring case and accents. Signs inside a word count (`0.6.1`,
`C++`) and a sign between short words joins them (`A / B`); one or two characters
must begin a word. A place narrows a search but never matches alone. Rows whose name
matches come first (`match.name`), then the rest; each part is newest first. `counts`
gives the total for each kind. When nothing matches, `words` says how many rows each
word of three or more characters would find alone.

A row has type, id, title, cardTitle (a board card with another name), description,
kind, createdAt, changed, star, itemCount and drawnCount (boards; every drawn element), place `{boardId,placementId}` or
null on Home, trail `[{id,title}]`, placeCount, here, preview, match and url. Preview
is `{kind:"image"|"html"|"pdf",resource,revision}`, `{kind:"image",url}`,
`{kind:"text",text}` or, for a board, `{kind:"board",tiles}` with up to four of
these, each with its placementId and itemId.

`group:"board"` returns `entries` instead: one per board, for its newest run of
changes with gaps of 30 minutes or less. Each has board `{id,title,cardTitle?,trail,drawnCount}`,
changed, from (when the run began), boardAdded, counts `{added,edited}`, total,
placementIds (up to 200) and rows, the newest eight changed Tinkas with their
placementId, changed and preview. A run names changes on that board itself; a new
nested board is its own entry and not also its parent's.

#### Changed dates

`changed:{at,what,basis,via?}` says when the content last changed. Adding, renaming,
describing and editing count, as do drawn text and elements on a board and what is on
it. Moving, resizing, grouping, restyling, starring, voting, commenting, build state,
archiving and viewing do not. A Tinka is also as new as its files: its resource,
preview, `-vN.html` family and the local scripts, styles and images its page loads,
except files loaded by Tinkas that have no board in common. A board is as new as
anything inside it, and `via` names what moved its date.

- basis `recorded`: Tinka recorded the change or its creation.
- basis `file`: a file's time on disk. File times from the moment of a clone, copy or
  pull are ignored; Tinka recognises one by metadata files it did not write itself.
- basis `atMost`: no later than this. The stamp predates recorded changes, or was
  written by an older Tinka or a migration, and may be a move, star or archive.

Items and boards store an optional `changed {at,what,sum,atMost?,wrote?,copied?}`,
written only by Tinka and refused in patches. `sum` fingerprints the ID and content;
when it no longer matches, an older app or a hand edit wrote the content and the
record is not used. Read the derived dates from responses, not this field.
`updatedAt` keeps its meaning, the last ordinary write of any kind, and
`workspace.recent`, default searches and conflict checks do not use `changed`.
Graph board responses add response-only `changes:{items:{ID:changed},boards:{ID:changed}}`
for the board and what is on it. The map is optional: `?changes=0` omits it, and so does
damaged metadata elsewhere in the workspace, which must not close this board; each board in the `home` and
`graph` workspace views has the derived `changed`, and `home` boards a `drawnCount`. Dates are worked out on every read,
and reading writes no board data.

The optional external `.discovery` cache contains 32 shards per collection and a
small manifest binding format, durable workspace, revision, source fingerprints
and per-shard SHA-256. Lookups check file membership and device/inode/size/mtime/
ctime, detecting ordinary same-revision manual source edits. Each canonical
commit updates affected summary shards and publishes the manifest last; feedback
revisions retain unchanged graph shards. Cache failure never turns a committed
canonical write into a reported failure. Missing/stale/corrupt cache rebuilds;
symlinks fail closed. Canonical corruption is reported without automatic repair.
workspace.rebuildIndex forces derived rebuild. workspace.inspect inventories
individual files independently of home membership, reports parse/identity/core
graph errors and never rewrites source or invents lost resource/home declarations.
Description text is searchable in full, so unusually large descriptions can grow
the summary cache; resource payload and inline document/review bodies are excluded.
workspace.json/items/boards/threads and existing migration/journal records remain
durable. Generated `.discovery` and `feedback-index` directories create their own
ignore file with `*` only when absent, preserving existing ignore choices and
avoiding new Git churn. Already tracked cache history is never automatically
removed. Cache contents need not travel with the durable metadata backup.

Targeted reads recover the journal, then load requested documents and immediate
cover data. The bounded parsed-document cache checks identity/stat and returns
independent clones. Search still stats all canonical item/board files; ordinary
graph mutations still load/clone/validate the full core graph. DAG validation is
iterative. GET `/api/workspace?view=header` probes only revision/identity;
view=home returns home summaries/owners/covers, view=graph returns containment and
placement geometry without document bodies/reviews/revisions/resources. Targeted
board responses include immediate childBoards layouts for correct shallow board
copying. The unqualified endpoint deliberately remains the complete export.

Seven first-class Tinka tools wrap `createDecoration` with focused schemas and
type defaults (`lib/tools.mjs`), returning `{revision,result:{boardId,decorationId,...},link}`:

- `text.create`: creates a `type:"text"` block (`width: 360`, `color: "palette:neutral"`,
  `textSizing: "auto"` by default even when `height` is passed unless `"fixed"` is
  given, and server-estimated `height` when omitted).
- `sticky.create`: creates `type:"region"`, `shape:"rectangle"` (`color: "palette:gold"`,
  `width: 220`, `height: 200`).
- `arrow.create`: creates `type:"line"` from paired `from`/`to` endpoints (`route: "curved"`,
  `endArrow: true`, `startArrow: false`, `color: "palette:sage"`, `text: ""`, with
  `x`/`y`/`width`/`height` computed automatically from resolved endpoints).
- `sticker.create`: creates `type:"text"`, `sticker:true` from `emoji` (preferred)
  or trimmed `text` fallback (`size: 112` for 112×112, `color: "palette:neutral"`).
- `shape.create`: creates `type:"region"` (`shape: "rounded"` default, `color: "palette:sage"`,
  defaults: `rounded` 240×130, `diamond` 240×180, `ellipse` 240×130, `rectangle` 220×200).
- `region.create`: creates a plain `type:"region"` without `shape` or `container`
  (`width: 420`, `height: 280`, `color: "palette:sage"`, `text: ""`).
- `container.create`: creates an auto-layout `type:"region"` with `container`
  (`layout: "vertical"`, `children: []`, `color: "#dbe5d3"`, `width: 144`, `height: 64`
  before child reflow, `padding: 16`, `gap: 12`, `columns: 2`, and optional
  `initialText: true` when `children` is empty, returning `result.initialTextId`).

`decoration.create` (and raw `createDecoration`) also supplies defaults when
`text`, `color`, `width`, or `height` are omitted: `text` defaults to `""`, `color`
defaults by type/role (`"palette:neutral"` for text/stickers, `"#dbe5d3"` for
containers, `"palette:gold"` for `shape:"rectangle"`, `"palette:sage"` for other
regions/shapes and lines), lines compute bounding boxes from `from`/`to` when
coordinates/dimensions are omitted (else `200×90`), and non-sticker `text`
defaults to `width: 360`. Omitting both `height` and `textSizing` on non-sticker
`text` in `decoration.create` sets `textSizing: "auto"` and estimates `height`;
passing an explicit `height` without `textSizing` to `decoration.create` retains
legacy fixed-height behavior (`textSizing` omitted).

Existing decoration types text/region/line gain region shape
rectangle/rounded/diamond/ellipse and paired line from/to. Each endpoint is exact
`{x,y}`, `{placementId,side,offset?,fallback?}` or
`{decorationId,side,offset?,fallback?}`. Side is top/right/bottom/left, offset is
finite 0–1 (default .5), fallback is `{x,y}`. Attachments target active same-board
placements or non-line decorations; new invalid references reject. Shape ports
project onto their silhouette. board.geometry returns the shared resolver's
coordinates and detached flags. Old lines retain box/flip semantics. A line can
store a finite optional `bend` from −10000 to 10000 board units. For a curved
route, this offsets its midpoint perpendicular to the start-to-end chord.
Existing curved lines without `bend` retain their original path. Straight and
elbow routes do not use it. The board renders the path, arrow label and comment
anchors from the same resolved endpoints and route. `thickness` accepts the
existing presets `thin`, `medium`, and `thick`, or an exact integer stroke width
from 1 to 100 board units for a line. Numeric strokes scale with the canvas and
use filled arrowheads sized to the available path. The endpoint coordinates and
comment anchors follow the same route. Scoped
createDecoration/updateDecoration/removeDecoration operations preserve peers;
updateBoard whole arrays remain supported. Owned target moves/removals freeze the
last resolved point before mutation while retaining target IDs. Missing targets
are detached, not silently retargeted. Manual removal may use legacy fallback.
Board copies remap placement attachments; decoration IDs stay local. Cross-board
moves leave source connectors detached.

Drawing colors accept a named palette value such as `"palette:blue"`, or
a custom hexadecimal value. A palette hue resolves to its light or dark ink,
fill or stroke, depending on whether it colors Text, a region or shape, or a
line or border. Text-block `textFill` and `textBorder.color` also accept palette
values. Custom hex values stay as saved. Light uses their authored hue, with
contrast correction for native text and lines. Dark derives hue-preserving
counterparts by surface role. Board colors, tile paper, native fill, ink and
strokes therefore change together. Native text checks the board, overlapping
regions and containers, and its own fill. Lines sample their visible route.
Text targets at least 4.5:1 and strokes 3:1 against those surfaces. Where one
foreground cannot contrast across both very light and very dark surfaces, a
contrasting halo keeps its boundary visible. Rendered corrections never save
over authored colors. The custom picker shows the stored value, including when
editing in Dark. Images, background artwork and embedded HTML retain their own
colors. Contrast sampling covers bounded native geometry, and cannot infer
the colors inside arbitrary images or web content. Choose from named colors in the
`decoration.create` tool schema. No workspace migration is required. Older app
versions may reject the new named colors.

A Canvas Text block is a board-local `type:"text"` decoration. Its `text` holds
Markdown (up to 20,000 characters); it needs no canonical item, placement or
resource file. For example, set `text` to `"## Outline\n- [ ] Sketch the opening"`
when calling `createDecoration`. Double-click the body or focus it and press F2
to edit in place. The editor offers formatting and Preview; Done, Escape and
Cmd/Ctrl-Enter keep the edits, while Cancel discards them. The rendered block
wraps at its width and scrolls when its content exceeds its height. Clicking
a task changes only its checked marker in the stored text and is undoable.
Select a Text block for its size control, ink swatch and alignment buttons.
**Aa** chooses the typeface. **Text box** holds fill, border, padding and height
controls. The panels open away from the
selected block when there is room. `textSize` accepts the existing `small`,
`medium` and `large` presets
or an integer from 10 to 144 in logical pixels. `textAlign` controls alignment
and `color` sets the foreground. Text contrast may adapt to the surface.
Labels on native stickies, shapes and areas accept the same numeric range.
The canvas offers named presets and a relative adjustment control. In a
compatible mixed selection, relative adjustments preserve size differences
until a member reaches a limit.
The following optional fields apply to Text blocks:

- `textFace` selects `serif`, `sans` or `mono`.
- `textFill` selects `none`, `paper`, `tint`, `strong`, a named palette fill
  like `palette:blue` or a hexadecimal color.
- `textBorder` is `{style:"solid"|"dashed",color?}`. Omit `color` for an
  automatic border, pass a named palette or hexadecimal color, or use `null`
  for no border.
- `textPadding` sets inner padding from 0 to 64 logical pixels, as an integer.
- `textSizing` selects `auto` or `fixed`. `text.create` defaults `textSizing` to
  `auto` unless `"fixed"` is passed; `decoration.create` sets `auto` when both
  `height` and `textSizing` are omitted (on non-sticker text) and keeps fixed
  legacy behavior when an explicit `height` is passed without `textSizing`. When
  `height` is omitted on an auto-height Text block, `estimateTextHeight`
  (`lib/text-height.mjs`) computes initial logical height from Markdown blocks
  (headings, lists, `[ ]` checkboxes, wrapped lines), `width`, `textSize`,
  `textPadding`, `textFace`, and `textBorder` with a safety margin (minimum 48 at
  default styling or 24 with custom `textSize`/`textPadding`, clamped at 100000).

Omitted style fields use the existing defaults on saved blocks. Use `text.create`,
`decoration.create`, or patch individual fields with `decoration.update`.
Copies retain styling and sizing mode. New Text created on Canvas starts in
**Auto height**. On Canvas load, live SSE updates, stylesheet/font readiness, and
`?overview` rendering, `Whiteboard.refreshAutoFit` measures `textSizing: "auto"`
blocks at their saved `width` and renders their exact fitted height in-memory
(reflowing parent containers and attached connector endpoints in the view) with
zero metadata writes or revision churn. Interactive editing previews fitted
height at the wrapping width and saves rendered height with the text; changing
type size in Auto height fits the block in the same write. Dragging an East or
West outline edge updates `width` and refits `height` in the same save while
preserving `textSizing: "auto"`; dragging a North/South edge or corner handle
switches to **Fixed height** (`textSizing: "fixed"`). Change modes in **Text
box**. **Fit height once** in that panel fits the block once while keeping its
sizing mode. Attached connectors follow the new bounds. Agents can supply
explicit logical dimensions and a sizing mode in one geometry patch. Store
geometry is authoritative for API writes.
Drag an edge or corner of a selected object's dotted outline to resize it.
Hold Shift on a corner to keep the object's proportions. Selected shapes,
stickies and Text expose the connection points directly. Those points stay
outside the object and keep the same screen size as you zoom. Delete or Backspace
removes selected drawings in one undoable step.
On a colored region, **Region options → Select section contents** selects the region and
objects completely inside it for a move or nudge. This selection lasts until
the next selection change. The overview displays saved, read-only text.
Named-root Markdown documents use their separate file-backed route.

#### Emoji stickers

A board sticker stores one Unicode emoji in a board-local Text decoration.
Supply `sticker:true`, the emoji in `text`, ordinary geometry and color, and an
optional integer `rotation` from −180 to 180 degrees clockwise. Omitted rotation is zero. For example, use `sticker.create` with `emoji:"🚀"`,
or `decoration.create` with a Text decoration (`text:"🚀"`, `sticker:true`,
`color:"palette:neutral"`, `width:112`, `height:112`). `decoration.update` can rotate or change a sticker and keeps its ID. Undo,
duplication, paste, grouping, and containers use the normal board operations.
Sticker search and category browsing use an offline catalog based on Unicode
Emoji 18.0 and English CLDR 49 annotations, with the [Unicode data notice and
license](../public/UNICODE-EMOJI-LICENSE.txt). The operating system supplies the
glyph, so very recent emoji may need newer system fonts to display. The board
stores no image bytes.

#### Canvas containers

A container is a board-local region decoration with an optional `container`
object. The decoration has no `shape` field. It uses `x,y` as the container's
anchor, `color` as its tint and `text` as its optional single-line title. Its
configuration stores the layout and ordered child references. Each child keeps
its own identity, dimensions and appearance in the board's decoration or placement
array. A placed Tinka still refers to the same canonical item and resource files.

```json
{"type":"createDecoration","boardId":"ideas","decoration":{"id":"evidence","type":"region","x":100,"y":120,"width":144,"height":64,"color":"#dbe5d3","text":"Evidence to check","container":{"layout":"vertical","children":["checklist","next-steps"]}}}
```

`layout` is `vertical`, `horizontal` or `grid`. `children` accepts up to 128
ordered unique references. A string identifies a same-board Text or shaped region
decoration. An object such as `{"placementId":"PLACEMENT_ID"}` identifies an
active Tinka occurrence on that board. A child belongs to at most one container,
and must be ungrouped before entering. Containers have one level. `padding` and
`gap` are integer board units from 0 to 128, defaulting to 16 and 12. Grid
`columns` accepts 1–8 and defaults to 2. Rows and columns fit the largest child
in each track, with leading-edge alignment. Membership order sets reading order.

The store derives the container width and height and the children's positions
in the same operation. Move the container by changing its `x,y`. Edit a child's
`width` or `height` to reflow the container. The browser fits Text set to Auto
height at its saved width (both in-memory at render time and with the text save).
`decoration.update` can replace the complete `container` object to rearrange its
members or change the layout. `container.create` (with `initialText:true` for a
blank auto-height Text block, returning `initialTextId`) and
`text.create`/`sticky.create`/`shape.create`/`decoration.create` (with optional
top-level `containerId`) create and append children atomically in one write.

`moveContainerMember` (`container.moveMember`) takes `boardId`, one
`member:{decorationId}` or `member:{placementId}`, and the destination `containerId`.
It can insert a loose child, reorder an existing member or move it between
containers. The optional zero-based `index` counts children after excluding the
moving member. Omitting it appends a new or transferred member and keeps the
index of a member already in that container. To release an existing member, pass
`containerId:null` with finite board `x,y` for the child's top-left position.
Membership, both layouts and affected geometry use one movement Undo/Redo receipt.

Removing a container leaves its children at their last board positions. Removing
a child, archiving a placement or canonical item, or moving a placement to another
board releases the corresponding membership and reflows its siblings. A restored
archive returns as a loose occurrence. Undoable removals and moves restore the
membership along with geometry. Copies of a container or board remap references
to the copied occurrences. Existing decoration-only containers keep their saved
format. An older app may reject typed placement references.

Annotations live in separate threads/ID.json: stable id, boardId, optional
itemId/anchor, author `{id,label,kind:human|agent}`, body, timestamps, replies and
resolved. addComment/replyComment/resolveComment are named feedback.comment/reply/
resolve; feedback.list reads compact filtered summaries or a complete thread.
General notes omit anchor. Point anchors use board-space x/y with optional
placementId or decorationId. Text anchors preserve quote/context/offsets/source
revision and report matched/uncertain/stale/unverified state after source edits.
Document re-anchoring: a saved text anchor follows its exact quote in the new rendered text when it can be placed without guessing. A quote that occurs exactly once moves there whatever its context; among several occurrences, the only one whose saved prefix and suffix both match exactly wins, else the one with the most matching context characters (prefix matched backwards plus suffix matched forwards, at least one) wins if strictly ahead of every other. The anchor takes the new start/end/sourceRevision and the 96-character context around its new place (the quote is unchanged), and the record's `reanchored` history gains `{from,to,start,end,at}` (at most 20). An edited or missing quote, a tie, or a legacy text model is never retargeted and reports uncertain/stale for review. Reads never write: a relocatable anchor lists as matched with a
computed `currentAnchor`; saves and `document.reanchor` persist it.
Comment status (1.1): threads may carry `status` (open, sent, working, addressed,
question, resolved; absent means `resolved ? "resolved" : "open"`, and `resolved` stays
its boolean alias), `statusHistory[{status,actor?,at,note?}]`, an addressee
`to:{kind:"agent"|"human",id?}`, `refs[{kind:"item"|"placement"|"decoration"|"board",id,boardId?,label}]`
on the comment and replies, reply `changes` (the same shape plus `note`), a
`targetLabel` snapshot of what it was placed on, author-only `editedAt`/`editHistory`
and `deletedAt`/`deletedBy` (messages stay on disk), and `updatedRevision`.
Operations: `setCommentStatus {threadId,actor,status?,to?|null,note?}` (feedback.setStatus),
`editComment {threadId,messageId?,actor,body,refs?}` (feedback.edit), `deleteComment
{threadId,messageId?,actor}` (feedback.delete); addComment adds `to`, `refs`,
`targetLabel` and `status` open|sent (sent needs to agent); replyComment adds `refs`,
`changes` and `status`; resolveComment adds an optional `actor`. An agent may not
resolve or reopen a human-authored thread (403). A person's reply on a question or
addressed thread for an agent moves it to sent. An unchanged status commits nothing.
Refs and changes in list results add `exists`, `state` and `currentLabel`.
GET `/api/feedback` accepts boardId,itemId,threadId,resolved,limit,cursor and
includeBodies. It also accepts status (comma-separated), to, toId, authorKind,
updatedAfter, since (an inbox position: `""` to start, then `nextSince`; unrelated writes
never invalidate it; not combined with cursor), includeHistory and includeDeleted.
`inbox --config PATH [--brief] [--since TOKEN] [--actor ID] [--json]` and the
`feedback.inbox` tool read thread files without a lock and write no metadata; a full
CLI run stores the actor's position in `.inbox-state.json` beside the config.
Comment and highlight reads take no lock and write nothing; a pending journal is read
as committed, and the feedback index is written only by commits and rebuilds.
`GET /api/inbox?actor=ID&since=TOKEN&wait=SECONDS(0–300)&label=TEXT` returns the
`feedback.inbox` shape, holding the request until something arrives or the wait ends;
`GET /api/agents` returns `{watching:[{actor:{id,label?},since}]}` and `/api/events`
sends `event: presence` with it. `inbox --watch [--timeout S]` waits through that
long-poll (or a file watch without a server) and reconnects automatically across in-place backend update swaps. Arrow anchors are
`{kind:"decoration",decorationId,along,offset?,x,y}` on line decorations;
`repinComment {threadId,actor,anchor,targetLabel?}` (feedback.repin) moves a point
or arrow pin with `anchorHistory`; agents may re-pin only their own threads. Scoped feedback/vote writes share the same lock/journal/revision/
retry cache without loading the complete graph. No message bodies/thread array
are added to the workspace header. Actors are self-reported, not authentication.
vote/item.vote takes itemId, actor and yes/no/abstain/null, where null clears that
actor's current value. Optional review.votes is keyed actor ID and preserves
note/star. References share votes. No installation-time data conversion is needed,
but older apps may reject/ignore new shapes/endpoints/votes/thread files; byte or
schema-number preservation is not old-app usability.

### Relative point and document anchors

A point anchor may add `relative:{x,y}`, finite fractions in inclusive 0–1,
with exactly one `placementId` or `decorationId`. Creation still requires finite
board-space x/y as its immutable fallback. Current target bounds derive the
location: `target.x + relative.x * target.width` and similarly for y. Placement
archive/removal, canonical-item archive/deletion, unavailable geometry or missing
board/decoration produces a detached creation fallback. `feedback.list` exposes
`anchorPoint:{x,y,detached,fallback}` for compact/full/single reads. Legacy anchors
without relative fractions remain fixed x/y. Threads are not rewritten by target
moves/resizes. This differs from connector endpoints' last-resolved fallback.

The shared Markdown model supports headings (levels 1–4), paragraphs, lists,
quotes, fenced code and simple inline links/images/emphasis/code. Raw HTML stays
literal; controls and image alt text are excluded from anchor text. Rendered
block/list separators are newlines, normalized by converting CRLF/CR to LF,
collapsing JavaScript Unicode whitespace to ASCII spaces and trimming. Other
characters/case remain unchanged. Offsets count UTF-16 code units. Inline text
anchors retain their exact source-text offsets and use the same context/revision
matcher without Markdown extraction.

`sourceRevision` is `sha256:` plus lowercase SHA-256 of raw source bytes, including
Markdown syntax and line endings. Selection records quote, normalized offsets and
up to 96 adjacent prefix/suffix characters; API bounds remain quote 20,000,
context 2,000 each and offsets 2,000,000. Exact saved position/quote/context with
the same revision is matched. A surviving unique context-compatible quote under
a changed revision is uncertain; a unique quote with changed context is also
uncertain without a precise highlight. Missing/ambiguous quotes are stale. Legacy
anchors without a revision may match a unique compatible quote. Unsafe,
unavailable, oversized or unsupported sources are unverified; absent canonical
items are detached. No case rewrites the original anchor or chooses a duplicate.

Local Markdown checks read regular named-root files through resource confinement,
with no-follow open, fixed 2 MiB bound and before/after size/time checks. Source
reads are memoized per feedback query; bodies are not included in responses.
Reader and panel use the same renderer. Only the current local Markdown reader
can relay a text selection through the exact mounted same-origin frames and
canonical item identity. Historical variants lack variant anchor identity and
therefore decline comment creation. Only confidently matched same-source quotes
receive precise reader marks. Reload source recomputes text/revision/marks and
retains an available heading; source freshness and quote confidence remain
separate facts.

### Local server push

GET `/api/events?workspace=RUNTIME_ID&board=BOARD_ID` emits named `snapshot`
events using existing board live state; omitting board emits Home `change`
invalidations. Every data event includes runtimeId. Loopback Host/same-origin
checks, live config roots and runtime identity are required before subscription;
stale identities fail 403. This query identity is a local namespace guard, not
an authenticated account. Existing JSON live/config/workspace routes remain
manual/agent read APIs.

Each server shares filesystem watchers for boards, metadata, named resources,
public shell and their relevant parents; external CLI writes and atomic file or
directory replacement invalidate views. Legacy board metadata participates in
fingerprints and keyed reconciliation; app-shell changes offer an explicit Refresh.
Watchers are primary; healthy streams
perform no periodic document scan. Events coalesce for 850 ms; a new subscriber
is served without waiting for that delay. Snapshots build once per subscribed
board per flush, every board at once, each sent as soon as it is ready, and
changes arriving during a build retain a dirty follow-up. Live resource stamps
read no file contents: a resource is stamped by its file's size, mtime, ctime
and inode, while an HTML or Markdown page, by item kind or file extension, can load
relative siblings and is stamped by its directory. A permission, tag or link change
moves ctime and counts as a change; one flush stamps each file or folder once. Metadata events refresh all subscribed board channels; resource events may also
reconcile more than the directly changed board. Filesystem watching is best effort.
The hub permits at most 128 streams, checks for more than 256 KiB queued output
before each frame/heartbeat and closes slow clients, and emits 15-second comment
heartbeats without file reads. A single large snapshot can exceed that threshold
before the next check. The hub tears down watchers/timers when the last client leaves. Failed/missing
watchers or snapshot reads report reconnecting and retry with 1.5–30 second
backoff; healthy roots do not get a periodic reconciliation loop.

A hidden tab closes its stream, because browsers allow about six connections per
host, and reconnects when shown. A page that opens hidden first synchronizes once,
so it can tell later that its files changed.

Initial connection, reconnection, visibility return and online return synchronize
current state rather than replaying an event history. Generation IDs are process
local and may restart. Before an in-place update stops the server, the hub emits
`event: updating` so all open browser tabs and same-origin Markdown editor iframes
hold and idempotently retry writes across the swap without showing transient
`"Reconnecting…"` flicker. Remote reconciliation preserves review drafts, defers
through active pointers/editing/writes and retains keyed media; changed active
content offers reload. The open comment card is the exception among editors: it is outside
the board, so typing in it holds nothing. The board refreshes, then the card takes the
thread's new state in place, keeping its composer or message edit, caret, focus and reading
position; a press on the card finishes first. A message edit is still guarded by the
version it started from. A Grid sorted by Last changed keeps its order, new cards last,
until the card closes. Source change notifications do not authorize replacing an
active reader or saving its draft. Independent project instances retain separate
hubs and config namespaces. No account service, registry or scheduler is added.

### HTTP and concurrent agents

GET `/api/workspace` returns `{enabled:false,revision:0}` before initialization, or the schema 2 snapshot with `enabled:true`, `items:[]`, `boards:[]`, `homeBoardIds` and `resourceRoots`. GET `/api/boards` lists home graph boards and unmigrated legacy boards; the complete destination catalog is in `/api/workspace.boards`. GET `/api/boards/:id` returns the schema 2 board snapshot with canonical `items` keyed by ID, or the legacy response for an unmigrated board. Workspace and board responses add derived `boardCovers` keyed by represented board ID, with `count` and at most four `tiles`; these are response data, not stored metadata. GET `/api/items/:id` returns one canonical item. GET `/api/items/:id/cover-thumbnail` returns a confined local HTML cover representation. `/resources/:rootId/PATH` serves declared local resources and preserves relative HTML asset URLs. GET `/api/resource-places?url=STANDALONE_PATH` (see [Standalone pages](#standalone-pages-and-back-to-tinka)) lists the placements that show a served file.

POST `/api/operations` accepts one operation as its JSON body. PATCH `/api/items/:id/review` accepts `{patch:{note,star},expectedRevision?,operationId?}`. POST `/api/workspace/migrate` requires explicit `{dryRun:true}` or `{dryRun:false}`. Legacy notes endpoints remain supported for legacy boards.

POST `/api/link-preview` accepts JSON `{url:string}` with the same current
`x-tinka-workspace`, loopback Host and same-origin write guards as operations.
It returns plain `{url,title,description,siteName,image?,author?}` metadata without
graph or resource writes. Invalid HTTP(S) URLs, credentials or malformed input
return 400; blocked or unavailable targets return 200 with a readable original-URL
or domain fallback. Fetching is limited to the explicitly supplied URL: public DNS
is validated and the connection is pinned for every hop, with at most three
redirects per document, six seconds total including DNS, and a 128 KiB oEmbed
bound. A page is read until its head has given a title and image, at most 512 KiB;
a longer page is cut there, not refused. X posts and YouTube videos, shorts and
playlists also ask that site's own public oEmbed address, sending only the pasted
URL. No cookies, authentication or HTML execution is used. An optional
image is a validated public HTTP(S) URL; images are not downloaded or proxied.
Ordinary board and resource reads never fetch URLs.

Every HTTP write requires `Content-Type: application/json` and `x-tinka-workspace` equal to the **live `/api/config.workspaceId`**. That machine identity preserves the existing config/boards namespace for the default metadata location, and additionally scopes a genuinely custom workspaceRoot. It is distinct from the durable `/api/workspace.workspaceId`. Same-origin Host/Origin checks and a 1 MB request limit apply. Every request, including reads, is refused with 403 unless its Host is `127.0.0.1:PORT` or `localhost:PORT`. A stale tab or changed live config cannot save into a different project. CLI operations address their explicit config and use the same locks.

Each operation may include `expectedRevision` and a unique `operationId`. A stale revision returns 409; reload and reconcile the intended edit before retrying. A repeated operation ID with identical payload replays its result; reuse with different input fails. The idempotence cache retains up to the most recent 64 operations, evicting older responses sooner when needed to fit the metadata byte budget. If a single exceptional movement receipt cannot fit, the original response still returns its full `history`; an identical retry retains the original result/revision but may omit that optional receipt. Independently held movement receipts remain valid after cache eviction. Successful operations return `{revision,result}` with created IDs and optional movement `history`. Invalid operations return 400, unknown targets 404, cycles/conflicts 409; no partial metadata change is committed.

### Standalone pages and Back to Tinka

A project HTML file served at `/resources/ROOT/PATH` (or a legacy
`/boards/ID/files/PATH`) is normally returned byte for byte. When a browser opens it
as the page itself, Tinka adds one tag, `<script src="/app/return-mark.js" defer></script>`,
before the last `</body>` (or at the end). That happens only when all of these hold:
the response is `text/html`, the request has `Sec-Fetch-Dest: document`, there is no
`Range` header, the URL has no `?tinka=off`, the file is at most 8 MiB and not
UTF-16, and the page has no `<meta name="tinka-return" content="off">`. The
response's Content-Length is recomputed. Every HTML response on these routes carries
`Vary: Sec-Fetch-Dest`. Tinka's own preview frames send `Sec-Fetch-Dest: iframe`, and
curl, agents and other tools send no Sec-Fetch header, so they all get the exact
file. Read files from disk, or fetch them without that header, when byte identity
matters. Images, PDFs, video, Markdown and other types are never changed. App pages,
cover thumbnails and remote URLs are unaffected.

The script does nothing inside any frame (`window.top !== window`), with the meta
opt-out or `?tinka=off`, or after Hide in this tab. It draws one custom element at
the bottom left with a closed shadow root, a fixed position at z-index 2147483000, no
globals and no page CSS in or out, hidden when printing. It re-attaches if a page
replaces its body. A page whose own Content-Security-Policy blocks same-origin
scripts shows no mark. Browsers that do not send Sec-Fetch-Dest, such as Safari
before 16.4, get no mark.

GET `/api/resource-places?url=PATH` takes the page's own path and returns
`{workspace,file,url,places}`. `workspace` is this config's runtime identity, and
`file` is the file's absolute real path. Each place is
`{boardId,boardTitle,placementId?,key,itemId?,title,number,revision?,href}`, listed
for every active placement whose item's content, or one of its saved versions,
resolves to the same file. That includes other items that point at the file, and
the concepts of an unmigrated legacy board. At most 50 places are returned. `href`
opens that placement's Tinka, for example `/boards/BOARD/#items/PLACEMENT`, plus
`~VERSION` for a saved version. The endpoint is read-only and follows the same
loopback Host check as every request. It returns 400 for any other path, and 404 or
403 under the resource rules. The mark chooses the place whose Tinka was most
recently opened in this browser (`localStorage` `tinka/WORKSPACE/recent-tinkas`,
written by the board view), else the only place; otherwise its ⋯ menu offers the
places. No item ID is added to resource URLs. The opened Tinka's Inspector uses the
same endpoint for Where it lives.

## Legacy boards

The sections below describe schema 1 folders. They remain readable without migration. For schema 2 items and direct organization operations, see the workspace contract above.

## Start and update this instance

Tinka is never version-pinned. Run `node /absolute/app/cli.mjs start --config /absolute/config.json`
whenever returning to boards. It verifies/reuses a healthy owned instance and runs
automatic update discovery at most once per rolling 24 hours (`CHECK_INTERVAL = 24h`,
`86,400,000ms`), reserving `lastAttemptAt` atomically *before* network I/O under a
dedicated non-blocking `.update-check.lock` (separate from `.app.operation-lock` so
checks never block CLI commands). Offline or failed checks consume the 24-hour
automatic window instead of retrying every few minutes, preserve any already-known
newer version offer and `lastSuccessfulCheckAt`, and never show `"Check failed"` on
the main canvas status bar. Visible Home and board pages trigger unforced refresh on
open, foreground return and when due; hidden tabs, `off`, and source checkouts do not
poll for releases.

Release discovery reads `https://tinka.metal-sole.com/version.txt`, falling back to
the `HEAD https://github.com/bladnman/tinka/releases/latest` redirect and direct
release asset URLs with `User-Agent: tinka-updater` (or `TINKA_UPDATE_FEED=/absolute/folder`
for local feeds). Default policy is `notify` (surfaces `"↑ Tinka X.Y available"` in the
UI and `current → latest` on `start`). `update` (bare `update` or `update now`) checks
online and updates straight to the **latest** release; `update status` is read-only;
`update check` forces an immediate online metadata check without installing;
`update later` snoozes notices for 24h; `update policy notify|auto|off` sets local
policy (`auto` installs compatible minor updates automatically, pausing for confirmation
only when a major or migration boundary is crossed; `off` disables automatic checks
and in-browser update prompts while still allowing manual CLI updates). `node tinka/setup.mjs` and
`node /absolute/tinka-install.mjs --project /absolute/project` likewise install or
update Tinka to the **latest** online release (`--zip PATH --checksum PATH` tests local
candidate packages; `setup.mjs` falls back silently to `tinka/packages/` only if
`tinka/app` is missing and offline). Use the same `--config` for every command.

New automatic configs choose a random 45000–45999 port. Normal `start` reuses a
verified matching instance; otherwise it binds the saved port first and retries
distinct random ports in that range (20 binds total), leaving foreign listeners alone
and saving/reporting any fallback port. During an in-place update swap, the restarted
server retries binding the **exact saved port** for up to 2 seconds across `TIME_WAIT`
so `auto` configs never hop ports mid-swap. Fixed and legacy ports stay fixed. Always
use the actual URL printed by `start` rather than an old bookmark.

The browser and updater use four routes. `GET /api/update` is read-only:
`{installed,version,display,project,agentCommand,policy,lastAttemptAt,checkedAt,lastSuccessfulCheckAt,nextCheckAt,checkFailed,refreshEnabled,latest,notice,install}`,
where `latest` is `{version,display,major,notes}`, `notice` is
`{kind:compatible|major|review|failed|deferred,version,display,major,reason,snoozed}`
and `install` is `{state:running|updated|failed,from,to,display,major,startedAt,reason?}`.
It carries no local paths except `agentCommand` (relative in a portable project) and is
empty for a source checkout. `POST /api/update/install` accepts `{version?,consent?:"major"}`
and starts a detached update to the **latest** release (`202 {install:{state:"running",from,to,display,major,startedAt}}`),
broadcasting `event: updating` over `/api/events` SSE and recording `updates.install.json`
and `updates.install.log` beside update state so the restarted server can report outcome.
There is no `NOT_PRISTINE` browser block (`.app.backup-*` is always saved), no `--to`
stale-offer rejection, and no extra `--major` flag gate when the user explicitly clicked
**Update now** (`400` on malformed input; `409` when running from a source checkout, when
`policy` is `"off"`, when an install is already running, when no newer update is available,
or when `review` / incompatible `migration`/`schemas`/`runtime` block installation). Once
pending browser saves flush and the swapped server answers `/api/health`, the **initiating
tab reloads automatically** preserving canvas zoom, pan, round, and open item, while *other*
open tabs or background CLI updates show the passive `"Tinka X.Y updated · Refresh"` prompt.
`POST /api/update/preference` takes `{action:"later"}`, `{action:"check"}`,
`{action:"refresh"}` or `{action:"policy",policy:"notify"|"auto"|"off"}` and returns
the updated view (`refresh` is unforced and shares the 24h `.update-check.lock`
window; `check` forces an immediate metadata-only check). `POST /api/update/updating`
accepts `{from?,to?,display?}` (strings up to 64 characters) and returns `200 {ok:true}`,
letting CLI/installer updates notify a running loopback server to broadcast `event: updating`
over `/api/events` SSE before stopping it. All three `POST` routes enforce the ordinary
JSON, loopback `Host`/`Origin` (`Sec-Fetch-Site`), and live `x-tinka-workspace` write guards.

Seamless swap sequence: stage verified archive into `.app.stage-*`, run a pre-flight
boot check *before* touching the live server, broadcast `event: updating` over
`/api/events` SSE so open tabs and Markdown iframes hold and retry writes cleanly,
drain and stop the verified owned server (cleaning up stale dead `.pid.json` and
foreground `serve` records within an 11s drain window), atomically swap `tinka/app`
(keeping `.app.backup-*`), rebind the exact saved port (2s retry), verify `/api/health`
(rolling back to `.app.backup-*` on failure), reconnect `inbox --watch`, and refresh
`tinka/setup.mjs`, `AGENTS.md` markers, `TINKA.md` markers, and pinless `tinka/project.json`.

## Start a board

Create a board with `node cli.mjs board create SLUG --config /absolute/config.json --title "Title"`. Its immediate folder under `boardsRoot` contains `AGENTS.md`, `board.json`, `rounds.json`, `build-state.json`, and `.state/notes.json`. Before the workspace is initialized, this is a legacy folder board: the workspace tools (`item.create`, `board.get`) cannot use it until `workspace migrate --dry-run`, then `--apply`, which keeps its ID. To fill a board with the workspace tools, create it with `tools call board.create` instead. The portable guide stays with the board. Use `board guide SLUG --config PATH` to add it to an older board without overwriting an existing guide. No installed skill is required. The app never executes a manifest or an experiment start command. Keep source and evidence in that external board folder; keep the application installation replaceable.

Keep durable boards in project version control, including assets, experiment handoffs and `.state/notes.json`. A portable project records its project label, relative boards path and release repository in `tinka/project.json` (`{ "schemaVersion": 1, "projectLabel": "...", "boards": "...", "repo": "bladnman/tinka" }`, never version-pinned); the checked-in `tinka/setup.mjs` installs or updates Tinka to the latest release and rebuilds machine-local config after checkout. See the [root README](../README.md) and [agent guide](AGENT.md). Existing external boards remain supported and need their own explicit backup or transfer; they are not automatically included by checking out a product repository.

New workspaces have no boards, and new boards have no experiments. Create only what the owner requests. Do not add a reference board, workspace guide, sample or starter experiment unless requested. Reference material is ordinary optional content and can be removed like any other item.

Before assigning work, add the dated round and every reserved concept slot to `rounds.json`. Give each concept a stable `id`, visible `number`, name, category, description, question, hint, and tone. Keep earlier rounds and revisions; add a new round or revision record instead of overwriting an accepted exploration. Mark each reserved slot with `node cli.mjs status --config /absolute/config.json --board SLUG ROUND/CONCEPT reserved "Owner and intended result"`. Change it to `building`, `review`, or `ready` as observed work progresses. A named owner or a status entry alone does not prove a runnable prototype. The reviewer should see the slot and truthful status before delegation starts.

## Board cover image

Each board owns the large image at the top of its card on the home page. The two sheets of paper are fallback artwork. The project's agent can create a simple, distinctive graphic that represents the board's actual subject, then save it with the board and set the optional `cover` field in `board.json`:

```json
{
  "schemaVersion": 1,
  "title": "A better first step",
  "description": "Different ways to begin.",
  "createdAt": "2026-10-15T00:00:00Z",
  "cover": "assets/cover.svg"
}
```

- Recommended canvas: **1200 × 600 pixels (2:1)**, or an SVG with `viewBox="0 0 1200 600"`. PNG, JPEG, WebP and SVG work. Aim for a small file, ideally under 300 KB.
- Use a board-relative file path, usually `assets/cover.svg` or `assets/cover.png`. The file lives inside this board's folder, outside the replaceable app. Absolute paths, URLs and paths escaping the board are not accepted.
- Prefer a clear visual idea, diagram or illustration. The board title is already below it; avoid tiny text, private information and important details near the edges. The image scales to the card; the title supplies its accessible name.
- Edit the image or change `cover` to update the card automatically. Omit `cover` to use the default paper artwork. Each board can use its own image; no image service or Tinka SDK is required.

The home page's **Change cover…** action prepares a prompt with the board's exact workspace, file location and image specification for its agent.

## Each experiment stands alone

- Give every experiment its own entry point and run instructions. Plain HTML can be served by any static HTTP server rooted at the board, or from its experiment directory if all referenced files are local. A framework experiment runs through its own documented start command and URL.
- Design with the target product's vocabulary, layout, and behavior. Do not copy the Tinka canvas appearance unless that is the product being explored.
- Keep the implementation free of required imports from `public/`, host-only globals, and required `postMessage` responses. Optional host preference messages must safely do nothing when the experiment runs alone.
- Put an `README.md` beside the entry point. Record the concept's purpose, exact command and working directory, required files and external dependencies, what is real, what is simulated, and what should transfer to the target product. This is the handoff; a screenshot or a board status is not enough.
- If shared assets or data are required, name their paths and explain how to carry them with the experiment. Keep user data out of release ZIPs.

The manifest is an adapter. For a static experiment, omit `kind` (defaults to `html`) and `path` (defaults to `rounds/<round>/<concept>/index.html`) when those defaults are correct. Explicit `kind` values are `html`, `image`, `markdown`, `video`, and `pdf`; `path` is board-relative. A framework preview can declare an explicit HTTP(S) `url` and a board-relative `handoff` README path. The URL is a preview location, not a command for Tinka to run. Document how to start and stop that framework yourself.

Custom entry paths can use any folder layout. Tinka watches their containing directory. Declare additional shared files or directories in `dependencies` so edits outside that directory refresh the preview too. The conventional board `shared/` and `assets/` directories are also watched. A separate framework server owns its own hot updates; Tinka does not execute its start command.

Minimal `rounds.json` example (valid even before the prototype exists):

```json
{
  "rounds": [{
    "id": "2026-10-14", "number": "01", "date": "October 14, 2026",
    "title": "A different starting point", "description": "Three directions to compare.",
    "concepts": [{
      "id": "quiet", "number": "01", "name": "Quiet",
      "category": "LESS TO LEARN", "description": "A focused first step.",
      "question": "Is the next action clear?", "hint": "Try the primary action.",
      "tone": "paper", "kind": "html", "path": "experiments/quiet/index.html",
      "dependencies": ["shared"], "handoff": "experiments/quiet/README.md"
    }]
  }],
  "revisions": {}
}
```

After adding the slot, record its state with `node cli.mjs status --config /absolute/config.json --board board-slug 2026-10-14/quiet building "Building the quiet direction."`. Updates to files and manifests appear automatically; a currently open experiment offers a reload instead of interrupting the reader. Preserve its ID when changing its label or path.

To offer a comparison, add `"2026-10-14/quiet": [{"id":"second","name":"Second version","path":"experiments/quiet-v2/index.html","hint":"Compare the first action."}]` inside `revisions`. Revisions can declare their own `kind` and `dependencies` as well.

## Review and transfer

Use `building` while implementation is active, `review` when the artifact is runnable and needs evaluation, and `ready` only after that evaluation. Compare behavior in the experiment and, when relevant, in the target product. Preserve the distinction between a concept, a tested prototype, a product implementation, and a release. Notes and review decisions live in the external board's `.state/notes.json` through the UI; installation and upgrades must not edit them.

## Remove an item

Each experiment and board has a **Remove…** action that prepares a copyable agent prompt. In legacy boards, the browser does not delete or move files. The prompt identifies the project, workspace, config, board and, for an experiment, its round and stable ID. Verify that identity against `/api/health` before editing.

When the owner supplies a removal prompt, remove exactly that target. For an experiment, save a recoverable manifest copy in the board's `.state` folder, then remove its concept and revision entries from `rounds.json`. Keep its files, shared dependencies, notes and build history; leave other IDs, numbering and rounds intact. For a board, move its complete folder to a recoverable archive outside `boardsRoot`, preserving all contents. Report the archive or snapshot location and verify that the target has disappeared from the review surface. Do not recreate removed reference material. An already absent target is a completed removal, not permission to choose a substitute.

Boards on Home appear last-changed first by default, including graph and legacy
boards together. In a board's Grid, Board order (the default) places nested board cards by the child board’s creation date within
each retained round, sorting only among board-card slots. Other items, Canvas
geometry, saved review order and reader comparison order stay intact. Renames,
notes and edits do not change this display order. Equal dates retain source order;
boards with missing or invalid dates follow dated boards in source order.

Graph board responses include a derived `childBoardCreatedAt` map from each
placed child board ID to that board’s creation date. This response-only field
distinguishes a newly created child board from its potentially older owner item;
it is not written into items or board metadata.

## Persistent text highlights and editing controls

`highlight.add`, `highlight.list` and `highlight.remove` are independent from
conversation threads. A highlight has no comment body. Canonical
`item.review.highlights` is an optional ID-keyed map of
`{id,author,anchor,createdAt,updatedAt}` records, with the existing self-reported
`{id,label,kind:'human'|'agent'}` actor and text anchor. The style is fixed muted
yellow; at most 200 marks and 256 KiB of serialized highlight metadata per item.
References share this map. Duplicating an item snapshots an independent map; mark
IDs are scoped to the new canonical item. Note/star/vote writes preserve marks,
and highlight writes preserve the other review fields. Targeted board/item reads
retain their full review contract; compact Home/graph/discovery omit review bodies.
A board with many heavily annotated items can therefore have a larger targeted
snapshot. Reader marks use the bounded targeted list below.

- `highlight.add` accepts `{itemId,author,anchor,id?,expectedRevision?,operationId?}`;
  the equivalent operation type is `addHighlight`. Current local Markdown or
  inline text is required. Exact source facts must still match; a unique quote
  and compatible context can be resolved once at creation. The stored anchor
  receives current UTF-16 offsets and raw-byte SHA revision. A changed source or
  ambiguous quote rejects creation; unavailable/unsafe/oversized sources reject it.
  The receipt is `{revision,result:{itemId,highlightId}}`, with no quote body.
- `highlight.list` accepts `{itemId,limit?,cursor?}`. GET
  `/api/highlights?itemId=ID&limit=100&cursor=...` is equivalent. Limit is 1–100,
  default 100. It returns `{revision,highlights,nextCursor}`; each record includes
  current `anchorStatus`. Cursors bind the item and workspace revision; stale
  cursors return 409. Source bodies are never returned.
- `highlight.remove` accepts `{itemId,highlightId,expectedRevision?,operationId?}`;
  equivalent operation `removeHighlight` hard-removes only that mark metadata.
  Its receipt is `{revision,result:{itemId,highlightId,removed}}`. An absent mark
  succeeds with `removed:false`. Operation IDs provide exact retry receipts;
  reusing one for a different request conflicts. Removal does not edit source,
  create a fake comment, or remove discussion/history elsewhere.

Highlight matching uses the same source rules as text comments: same SHA and
compatible quote facts are matched; a changed SHA is never painted as a current
match. Changed/ambiguous/missing sources retain the original saved anchor under
source-changed status. Reader Comment and Highlight are separate selection actions.
Comment opens the compact conversation inside the existing reader; source/frame,
variant and selection remain mounted. Narrow/reflowed readers may minimally reveal
the same selected Range without reloading source. Historical variants remain
read-only for annotation creation. Frame relays retain same-origin, exact-frame,
current canonical-item checks.

Multiline notes, sticky/connector text and comment/reply composers keep plain Enter
as a newline. Their scoped Cmd/Ctrl+Enter uses the same pending-guarded save/post
path as the button, with an OS-appropriate visible hint. IME composition and held
keys do not submit. Empty notes/text can be cleared; empty comments remain invalid.
Existing card-popup, reader Notes and legacy board notes still autosave, with the
shortcut providing an explicit flush. Failed writes retain drafts and report
without stealing click-away focus. Comment click-away preserves the draft and
never posts it. Escape dismisses the innermost editor/conversation/control before
the reader or canvas selection, returning focus where appropriate.

Card More and the viewport selection toolbar expose controls hidden at small
saved sizes, including exact board-unit geometry. They do not enlarge cards on
load. Whole-body dragging an attached connector preserves attachments. On a
selected arrow, the route toolbar offers Straight, Elbow and Curve. New Canvas
arrows start curved, and moving the diamond on a selected curve saves its
`bend` in one undoable update. Endpoint handles reconnect to a target or release
as free points. Reverse swaps complete endpoint objects, flips any signed bend
to preserve the curve, and recomputes the compatibility bounding flags. Active text editors are protected
from in-flight and subsequent board refreshes.

Simple Markdown pipe tables are bounded to 16 columns and 200 rows, use existing
inline rendering, and share browser/Node text extraction. Source bytes are never
rewritten. Newly captured Markdown anchors carry `textModel:'markdown-v2'`; raw
source SHA remains a hash of the same raw bytes. Missing textModel means legacy
extraction. Where current and legacy extraction agree, existing compatible facts
can still match. Where table extraction differs, legacy anchors retain their
saved facts and become uncertain (or stale when absent), with no precise paint.
An explicitly unknown saved model is unverified. New supplied model values accept
only markdown-v2; inline text keeps its existing exact text semantics. Quote-only
highlight creation can resolve once against current extraction and records its
model. Legacy exact offsets/SHA on changed table extraction reject creation until
the caller supplies current model/facts, rather than being silently retargeted.

A scoped transaction rejected solely for its expected workspace revision returns
409 `{error,code:'WORKSPACE_REVISION_CHANGED',revision}`. The browser may retry
only `addComment`, `replyComment` and `addHighlight` once with that locked revision.
The semantic operation payload and operationId stay unchanged; expectedRevision
alone changes. The source/target is validated again under the normal transaction.
Other409s and target validation errors do not trigger this retry. An additional
revision race leaves the draft and offers another Post attempt. Unknown/lost write
acknowledgments retain the operationId for deliberate retry and exact replay.
No reader/source reload is required. Notes, sticky edits, geometry, resolution,
votes and removals retain their existing conflict protection.
Graph operations rejected solely for `expectedRevision` return the same 409 `code`
and current `revision`. Browser arrangement actions that receive it (Canvas drags
and resizes, drops into a board or onto Parent, cover lifts, port-drawn arrows,
keyboard nudges, tile edge and keyboard resizing, and movement
undo/redo) resubmit the same operation and operationId once, only if every target
still has the exact state the action started from: re-read placement geometry,
complete decorations or attached endpoint geometry, or, for undo/redo, the
receipt's own fields that the server verifies. Any real change is still
rejected and reported, with a visible rollback where the action had moved anything.

## Where you were

Each board has one note in this browser, `localStorage` `tinka/WORKSPACE/BOARD/place`, and
the same in `sessionStorage` for this tab's reload and Back (`public/kept-place.js`,
`board-place.js`). It is never sent to the server, and no board, item or thread file says
who read what.

- **The note.** `{at, read?, zoom, x, y, w, h, rest?, near:{id,dx,dy}, grid:{id,dy,top},
  open:{key,revision}}`: `at` last touched; `x, y` the middle of the window in board units;
  `near` the nearest thing and the distance to it; `rest` when the view was the board's own
  start; `read` once the board was really read (ten seconds of moving about, or something
  opened or written). Home and the panel list only boards with `read`.
- **Coming back.** The middle follows `near`; without it the same spot, if something is
  there; else the board's start. An address that names a Tinka, comment or placement wins,
  and does not replace the note until you move.
- **New since** counts Tinkas and boards on this board with `createdAt` after
  `read` (`at` where nobody has read yet), once each: not changed ones, nor texts, notes and
  arrows, which carry no date, so nothing ever says that nothing is new. The time shown is
  the same `read`: a glance makes nothing old. What you add yourself counts as reading.
- **Limits.** A note that cannot be read, or whose board is gone, is passed over without a
  word and never keeps a board from opening; the notes of the last 200 boards are kept.
- **Home.** "Where you were" shows up to three boards (`home-places.js`), drawn at the kept
  place by `place-cover.js` from the board's own record and the stored pictures (see "Large
  boards"); nothing runs in them. Questions are open threads with status `question`
  that you have not replied to since it was asked.
- **Reopening** what was open when you left does not count as opening it: its time in the
  list of opened things stays as it was.
- **Rename and archive on Home.** Archiving, restoring and their Undo look at these boards alone:
  after other work was saved they read again and retry, and the Undo button stays until it has
  worked. A board
  that also lies as a card in a container gets no Undo, because archiving closes the gap there
  for good; the notice names *Archived boards* instead. A rename saves the board's title and
  its card's, each guarded by the name on screen; a press on a link waits for the save, and
  stays when the name is refused; a page that closes during a save hands both to the
  browser (`keepalive`, same operation IDs). Only Enter or a press elsewhere in Tinka saves: a
  name half typed when the page closes is kept as typed words (scope `names`) and stands in the
  field the next time.

## Project Navigator

Home and every board share one read-only panel at the left, labelled "Recent and
find" (`public/navigator.js`; markup `navigator-rows.js`, pictures
`navigator-pictures.js`). It reads `/api/search?view=list` and the compact graph
view and writes no metadata.

- **Opening.** The pointer resting 160 ms on the toggle shows it (a *peek*) without
  moving focus; never with a button held, during a drag, or for touch. A peek closes
  320 ms after the pointer leaves, 700 ms on the way from the toggle to the panel;
  the strip by the window's edge and outside the window count as staying. Clicking the
  toggle or the search field, typing, or the pin *holds* it: Escape, a pick, a press
  elsewhere or the toggle closes it. Opening a run or changing view does not hold it.
  While a peek shows and no text field, editor or menu has focus, typing goes to its search
  from the first character and holds it; arrows, Delete, Backspace, Enter and a first Space
  do nothing, and Command/Control/Option chords keep their meaning. A sandboxed page that
  has focus inside an opened Tinka keeps its own keys.
  Cmd/Ctrl-K, `/` and Find open it held, in search. Escape clears the search, then
  closes and returns focus. ArrowDown/ArrowUp move between rows.
- **Docking.** The pin docks it at 400 px (windows 720 px and wider), browser-local per
  workspace. Its view and search survive a reload in that tab.
- **Views.** *Recent* starts with up to three boards read last in this browser, without the
  current one (`public/read-places.js`), then *Everything you opened* (a view of its own,
  by day; Home opens it with `tinka:navigator-open` and `{view:'opened'}`). Enter in the
  empty search field opens the first of those rows. Then: `group=board` entries, about 14 open, older ones folded to one
  line per month; a run lists up to eight Tinkas and says how many more. *This board*:
  `kind=here`, newest first (not on Home). *All boards*: the graph tree by name, open to
  the current board, with finite traversal even for manually malformed cycles. The list
  is read again on opening, on this board's live changes, and each minute while docked.
- **Search.** All, Boards, Tinkas and This board replace the views while there is a
  query. This board dims cards that do not match (`#world.is-dimming`) and neither hides
  nor moves any. When nothing matches, only single words that would match are offered.
- **Pictures.** Images and text are drawn directly. An HTML item uses the sandboxed
  `/frames/items/ID/cover.html` frame, loaded only once its row scrolls into view, two at
  a time and at most 12 alive, inert, behind its kind icon until ready, and kept between
  openings.

Result links use `/boards/ID/?reveal=PLACEMENT_ID`. The target board clears only its
current in-memory filters, brings the placement into view at up to natural size,
rings it for about three seconds, focuses its Open control and announces the result.
A Recent row carries its run in `sessionStorage` (`reveal-run`), so the board frames
and rings every changed placement, focuses the newest and selects nothing. Responsive
viewport changes keep a found target visible until the user resumes canvas navigation.
Saved placement geometry and Grid/Canvas preferences stay unchanged. Navigation saves
the origin tab viewport for browser Back. Missing or archived targets report their
unavailability without substituting another item.

### Dates on cards and sorting

`public/age-tags.js` owns the wording, the newest group and the layout for boards
(Canvas and Grid). Dates come only from `changes` (boards) and `boards[].changed`
(Home, under each board's name); without them a card shows no date.

- Wording follows `relative-dates.js`. Two cards that would read the same day also get
  the time. Short of room the time goes, then the date; a date other than today or
  yesterday never appears without its day.
- The newest group is everything within ten minutes of the newest; over a third of the
  board it narrows to the same minute; still over half, nothing is marked.
- A tag keeps its screen size, sits on the card's top edge and covers no name, control,
  drawn text or other card. Without room the newest keeps a dot. When none of the newest
  can show its date, no older card shows one either.
- Cards that would all read the same show no tags; the status line and the board
  Inspector say it once, and only what is true of the whole board. When its own date
  agrees, to the minute or else the day: "All changed Oct 21" ("by" when a part is only
  known to be no later, or drawings have no date). When it changed on a later day: "Cards
  all Oct 21 · board changed Nov 6". When neither is true, or the status line is hidden or
  too narrow, the cards keep their tags.
- When no card shows a date, the line says "Last changed Nov 21", the board's own date.
- A saved file brings new dates without a redraw: tags, the line and button names change in
  place after one read of the board. A Grid sorted by Last changed reorders once no menu,
  editor or drag is open.
- `basis: "atMost"` reads "No later than …" on hover and in the accessible name. Every
  card's Open control includes its changed date.

A board's Grid sorts by Board order (the default: saved order, nested boards newest
created first in their own slots), Last changed or Name, browser-local per board. Home
sorts by Last changed (the default), Newest created or Name. Sorting is only a view.

Tile surfaces use opaque tonal stone in Light and green-stone in Dark, with
14-unit host insets and no decorative resting outline. Authored preview content
and explicit paper choices retain their own appearance. Dots fade substantially
at 50% zoom and disappear at 25%. Legacy cards share the compact title, favorite,
notes state and ellipsis anatomy; their removal action still prepares an agent
prompt and does not mutate or delete files. Schema 2 removal remains undoable
placement removal. Tile Notes opens a draft editor: Save note or Cmd/Ctrl-Enter
commits, Cancel discards that draft, and Escape/click-away retains it for return.
Failed saves keep the draft available for retry. Reader and Inspector notes keep
their existing autosave behavior; notes and favorites remain shared by references.

Unsaved words live in localStorage through `public/typed-words.js`, one key per entry
and page: `tinka/WORKSPACE/typed/SCOPE/ID/PAGE`. A page holds the Web Lock
`tinka-typed/PAGE` while it lives and writes `tinka/typed-left/PAGE` when it closes;
another page takes an entry only once it finds that mark or the lock free, on load or
when the person opens that place. An entry is removed only when its words were saved
or thrown away: a page takes one entry per place, the newest, and leaves the others
until its own is gone. Nothing is sent per keystroke: `public/typed-return.js` saves board text as one
guarded `updateDecoration` and a document through its usual PUT with the revision it
was typed on, only while the text it was typed over is unchanged.

### Guarded common saves

New callers can POST an additive envelope to `/api/operations`, use the same JSON
with `workspace op` / `workspace.apply`, or call `workspace.guarded` with its three
arguments `operationId`, `operation`, and `baseline`:

```json
{"type":"guarded","operationId":"save-unique-id","operation":{"type":"review","itemId":"opening-idea","patch":{"note":"Try a shorter introduction."}},"baseline":{"version":1,"facts":[{"kind":"itemField","itemId":"opening-idea","field":"review.note","present":true,"value":""}]}}
```

The inner operation carries neither `operationId` nor `expectedRevision`. Keep the
whole envelope, including its baseline and outer ID, immutable after dispatch.
An identical acknowledged retry replays before checking current facts; conflicting
ID reuse rejects. The existing bounded 64-operation retry window still applies.
An older app rejects the unknown `guarded` operation or `workspace.guarded` tool;
callers must preserve the draft and must never downgrade to an unguarded save.
Existing operation shapes retain their revision checks and omission behavior.

Facts come from the ordinary targeted board/item/feedback response already read
by the editor; a separate baseline-fetch request is unnecessary. A fact is one of:

- `{kind:"boardField",boardId,field,present,value?}` for `updateBoard` fields
  `title`, `description`, `reviewOrder`, or `background`.
- `{kind:"itemField",itemId,field,present,value?}` for `updateItem` fields `title`,
  `description`, `number`, `content`, `preview`, `revisions`, or `build`, and `review`
  fields `review.note` and `review.star`. Changing any content/preview/revisions/build
  field requires facts for all four, because these form one logical edit group.
- `{kind:"commentField",threadId,messageId?,field,present,value?}` for a root or
  reply message's `body`, `refs`, and `deletedAt`; all three are required by
  `editComment` and `deleteComment`. `setCommentStatus` and `resolveComment` require
  root-thread `status` and `to` facts. Omit messageId for the root (its own ID is
  equivalent). Other replies can change independently.

The server derives required facts from the concrete patch, rejects missing,
duplicate, unknown or differently scoped facts, then compares them under the same
workspace lock as the commit. Use `present:false` and omit value for a missing
field. A present null is `{present:true,value:null}` and differs from absence.
Only the read model's established defaults normalize: `review.note` to `""`,
`review.star` to false, a missing thread status to resolved/open from its boolean
alias, missing `to` to null and missing message `refs` to `[]`. These normalized
facts are always present. Response-only reference properties `exists`, `state`
and `currentLabel` do not participate. Object key order is immaterial; arrays and
all saved values remain exact. No workspace timestamp substitutes for facts.

Unrelated revisions can succeed immediately. A changed fact or unavailable target
returns 409 `code:"GUARDED_PRECONDITION_CHANGED"`, current `revision`, and compact
`conflict:{kind,targetId,messageId?,field}`; retain the draft, refresh that target,
and reconcile before a new save. Malformed or incomplete baselines return 400
`code:"GUARDED_BASELINE_INVALID"`. Lock contention returns 409
`code:"WORKSPACE_BUSY"`; retry the same frozen request when the writer finishes.
Other target/author/source/validation errors keep their existing meanings and do
not authorize replay with altered facts. Guarded status no-ops also check replay and guards under the lock before returning
unchanged. Legacy status no-ops retain their existing early unchanged response.
Version 2 adds the structural operations below. Version 1 keeps its exact common-save contract.


### Guarded structural edits (baseline version 2)

The same `guarded` envelope and `workspace.guarded` tool accept
`baseline:{version:2,facts:[...]}`. Version 1 is unchanged. A modern targeted board
read carries `structural:{version:2,scope:"board",items:{...}}`; the item map adds
compact lifecycle facts for its immediate child-board placements, using documents
already loaded for covers. Full workspace exports mark `scope:"workspace"`.
Graph-view boards mark `scope:"identity"`: these support an additive destination,
not source layout edits. These are response projections, never persisted metadata.
An omitted decorations/review-order collection in an old or compact response is
not evidence that it is empty.

`public/structural-guard.js` exports the pure `structuralBaseline(operation,context)`
helper used by browser and server. Context has `boards` (array or ID map), `items`
(array or ID map), and `resourceRoots` when resources are referenced; retain each
board's structural marker. Its result is null when the operation is unsupported
or the actual read snapshot lacks required facts. Capture this result before
optimistic changes, queuing or asynchronous clipboard/file work, and freeze the
whole envelope for retry. The server derives and checks the same projection from
its locked current graph before executing any mutation or writing import bytes.
There is no preliminary revision rejection or replacement watermark.

Version 2 currently covers:

- Placement position, resize and presentation (`updatePlacement`), translation,
  arrangement, restacking, occurrence duplication, grouping and ungrouping.
- Drawing create/update/remove, container membership, and `updateBoard` with a
  decorations-only replacement patch. Whole-array replacement deliberately guards
  every existing decoration and its connected dependencies.
- Placement `remove` (including mixed drawings) and `archive`, `createItem` onto an
  existing board, and `pastePlacements` from its immutable copy-time clipboard.
- `move` and `reference` with source placement IDs and an existing destination;
  parent featuring requires the actual parent layout snapshot.
- File and document creation through the separate guarded import transport below.

Facts have exactly these forms:

- `{kind:"boardStructure",boardId,value}`. For additive destinations value is
  `{id,ownerItemId}`. A source layout projection adds `placements` and `decorations`
  as sorted `[id,completeSavedValueOrNull]` pairs, `groups`, filtered `reviewOrder`,
  `placementOrder`, and `decorationOrder`. It includes selected targets, incoming
  and outgoing attached arrows, their endpoint targets, and complete connected
  containers/groups. The relation walk uses an adjacency list and queue; chains
  do not repeatedly rescan the board. Explicit restacking and drag-drop restacking
  have board-wide dependencies because their side effects can change peers.
- `{kind:"itemStructure",itemId,value:{id,childBoardId,archived,deleted}}` for board
  owners and canonical items represented by the affected placements. Child-board
  absence normalizes to null; archive/delete normalize to booleans. Shared aliases
  therefore cannot hide canonical lifecycle/topology changes. Titles, note/star,
  build and content edits stay independent of occurrence geometry.
- `{kind:"resourceStructure",value:[[rootId,registrationOrNull],...]}` binds the
  named roots referenced by a new item or pasted clipboard. Copies retain the
  clipboard's content/review; they do not replace the current originals.

Missing, added or changed dependency facts reject the whole operation with the
same `GUARDED_PRECONDITION_CHANGED` conflict code, with one exception. A plain edit or
move (`updateDecoration` without `type`, `from`, `to` or `container` in its patch,
`updatePlacement`, `translatePlacements`, `arrangePlacements`) needs only its own targets:
each still exists with the same type, item, lifecycle and archived state, and every field
the operation writes equals the baseline (for a translation its place and arrow ends, for
an arrangement also its size). A move also needs the same container and group. Inside a
container `x` and `y`, and on an arrow end `fallback`, are derived and not compared. So
text saves while others recolor it or add a line beside it, and a drag saves while other
cards change. Callers still send the full baseline. Missing required board facts,
unknown kinds, duplicate facts, unknown operations and malformed envelopes fail
closed with `GUARDED_BASELINE_INVALID`. Facts are capped at 20,000 and the store
limits a guarded envelope to 4 MB; ordinary HTTP still has its 1 MB JSON limit.
Normal live resource, attachment, containment-cycle, active-target and signed
movement-history checks all still run. Exact acknowledged retries replay before
fact checks, using the unchanged bounded operation receipt window.

`POST /api/imports` metadata and `POST /api/documents` JSON may add
`type:"guardedImport"` and `baseline` version 2, omit `expectedRevision`, and retain
their required `operationId`, workspace/target and geometry fields. Build the
baseline for `{type:"importFiles",targetBoardId}` from the destination read.
The `files.import` CLI tool accepts the same addition. File descriptors and hashes,
all metadata and target facts are validated before the batch writes any new
resource bytes; one failed member rejects the entire batch. Existing legacy
metadata with `expectedRevision` remains supported. Older servers reject the new
`type`/`baseline` fields; never strip them and resend after rejection. Multipart
metadata retains its 16 KiB limit. Existing I/O interruption recovery remains:
originals already written before an I/O failure are retained for manual recovery.

Exceptional modern paths retain an explicit revision captured with the actual
source snapshot: canonical `duplicate`, `archiveItem` and `deleteItem`; board
creation/child attachment; move/reference with `itemIds`, new-board or Home
destinations; `updateWorkspace`; mixed board metadata/decorations patches; and
any path whose snapshot is incomplete or whose guarded envelope exceeds the
client's transport budget. Choose that strict revision path before dispatch,
never after a rejected guarded request. Browser clients reserve 900,000 UTF-8
bytes for operation JSON and 16 KiB for import metadata. A stale strict revision
requires reconciliation, not a retry with a newer workspace watermark.
`restoreMovement` continues to rely on its server-signed receipt. Canonical destructive operations remain outside movement Undo/Redo.
The original raw operation shapes and their omission behavior remain compatible.

### Things a newer Tinka saved

A workspace can hold what this version does not know: another kind of drawn thing, shape,
arrow attachment, container layout or field, group field, card presentation, board
background or item content (`lib/leave-alone.mjs`). "Not known" is whatever the ordinary
checks refuse in the state as it was before the write.

- A write that does not touch such a thing goes through, and the thing is saved again
  byte for byte. Known things beside it can be edited, moved, grouped, deleted and undone.
- A write that would change, convert or copy it is refused with 400, and nothing is saved.
  For a container that includes adding or moving something in it (words in its children
  can be edited; it is not laid out again).
- What a person can see and choose, they can delete: `remove`, `removeDecoration` and
  `deleteItem` of exactly that thing go through. Deleting a member of such a container or
  group takes only that member out. `restoreMovement` puts back the saved bytes, or
  refuses; it never puts back a part. Leaving a thing out of an `updateBoard` list is not
  deleting it, and is refused.
- What this version does not show is never deleted along with something else unnoticed.
  Ungrouping a group with unknown fields (or deleting its members until one is left) and
  `deleteItem` of a board that holds unknown things, itself or in a board on it, answer 409
  with `code:"NEWER_THINGS_HIDDEN"` and say what would go. After the user agrees, send the
  same request with `includeNewer:true`. `remove` of a board's card deletes nothing on
  that board, so it does not ask.
- New and changed things are checked in full as before. Migration and discovery, which have
  no earlier state, check everything. Comment threads are not covered.
- A card moved to another board gets a new placement and takes extra fields along.

### Home card arrangement

Workspace metadata may contain optional `homeLayout:{BOARD_ID:{x,y,width,height}}`. It records Home card geometry independently of `homeBoardIds`; positions are nonnegative finite board units up to 10000000, width 160–10000 and height 120–10000. `updateWorkspace.patch.homeLayout` replaces this map and the compact Home response exposes it. Home layout saves use the strict displayed `expectedRevision`, captured before dispatch. A stale save rejects without a newer-watermark retry. Unknown board IDs may retain geometry for an unavailable legacy or removed Home card; the field creates no board, placement or membership. Omission preserves current geometry. Older readers ignore this optional field and existing `updateWorkspace` patches to other properties retain it. No migration is performed.

The default Home remains Grid when no layout or browser preference is saved. Arrange is available on two or more selected active graph board cards in Grid or Canvas and enters Canvas; sorting remains a Grid view action. Home reuses the board's Arrange calculation/menu, while layout Undo/Redo saves only Home geometry, checks the expected layout before replay, and never rolls back membership, board content, notes or resources. Home cannot apply canonical-placement grouping, clipboard copying, drawn elements or resizing through this geometry map. Legacy boards remain links with their explicit conversion route.
