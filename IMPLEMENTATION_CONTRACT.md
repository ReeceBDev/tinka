# Tinka implementation contract

Internal package/archive name: board-room for installer compatibility. UI name: Tinka.
Node >=22, no runtime npm dependencies. Application lives independently of data.
CLI entry cli.mjs, server server.mjs, public files public/. Config JSON external:
{ "schemaVersion": 1, "port": 43821, "portMode": "auto", "projectLabel": "Atlas", "boardsRoot": "/absolute/path/to/boards", "title": "Tinka" }

## Schema 2 workspace

Explicit `workspace init|migrate --apply` enables schema 2. Dry-run is the default;
installing/upgrading never migrates data. `config.workspaceRoot` is an optional
absolute metadata location; default `boardsRoot/.tinka` stays with versioned project
boards. Custom absolute roots require explicit backup/restoration on other machines.
Config/metadata/resources remain outside replaceable app paths, including through
symlinks. The installer validates custom metadata locations before replacing files
and preserves external config without relocation.

The store has workspace.json plus per-item and per-board JSON and migration
receipts. Shared reads/writes take a project-local lock; redo journals recover
interrupted multi-document commits before snapshots are exposed. Locks are reclaimed
only for provably dead recorded owners, named by owner.json or by its unfinished temporary
file. Missing/unverifiable ownership and orphan
recovery guards fail closed with 409; manual recovery requires verifying all
workspace writers are stopped, preserving/renaming the orphan lock/guard metadata
and retaining pending.json for redo. No unsafe timeout break or universal power-loss
guarantee is provided. Operations carry
optional expectedRevision and operationId; stale revisions or conflicting reuse
return 409. The most recent 64 operation receipts support idempotent retry.

Canonical items have stable id/title/description, optional content/preview/resources,
optional childBoardId, revisions, review {note,star,updatedAt}, build
{state,message,updatedAt}, creation/update timestamps and optional archive/delete
timestamps. Content kinds: html,image,markdown,video,pdf,url,text,note,audio,file;
content may hold resource {rootId,path}, HTTP(S) url, text, openMode and declarative
startInstructions. An item may have content and children together, or neither.
Items and boards may hold `changed {at,what,sum,atMost?,wrote?,copied?}`, stamped only in
commitStore by comparing content parts before and after (lib/changes.mjs). updatedAt is
independent of it. File dates, nested dates and runs are derived on read, never stored.
No command execution or file deletion is performed. Ordinary board reads do not
fetch remote metadata. Explicit URL paste may call POST /api/link-preview for
bounded public HTTP(S) metadata: DNS-pinned public addresses, redirect/timeout/size
limits, plain escaped metadata only, and no resource-file writes or remote HTML
execution. Saved preview.url images load in the browser with no-referrer; local
preview resources retain priority.

Boards have ownerItemId, placements [{id,itemId,x,y,width,height,z,...local state}],
reviewOrder, retained rounds, decorations and optional background. Placements share
canonical review; geometry, optional presentation and local archive state are board-scoped. Presentation accepts mode card/panel/icon, an optional viewport with integer width/height from 40 to 10000, and an optional hexadecimal paper color. Absence on stored placements retains cards; createItem defaults visual kinds (html/image/video/pdf/markdown) and saved-image previews to explicit panel at 720×560, with explicit mode/geometry taking priority. Title-only ideas retain cards; no saved placement is migrated. Panels fit the complete HTML/image viewport without cropping. The tile's ⋯ menu groups Open experiment, Handoff when available, Notes and Remove from board; Details…, right-click Details… or ⌘/Ctrl-I opens the nonmodal right-side Inspector with notes, feedback, Full preview, Compact card, Icon and paper choices, readable created/edited dates and item actions. Notes/star remain canonical; appearance remains placement-local. Presentation patches replace the object, so clients preserve existing viewport and paper values when changing one field. Line decorations optionally accept boolean endArrow/flipX/flipY for an arrowhead and its endpoint orientation within the positive-size bounding box; absent flags preserve existing lines. Lines also optionally accept boolean startArrow/dashed, route straight/elbow/curved and thickness thin/medium/thick; absence keeps straight, medium and solid. Text and region decorations optionally accept textSize small/medium/large and textAlign left/center/right; absence keeps their defaults. Text, Colored region and Arrow are available from Add with direct on-board controls; ordinary lines remain supported decoration metadata. Containment
is a DAG, with explicit homeBoardIds. Resource roots are named workspace-relative
folder paths; files remain project-owned and standalone. Duplication creates a
new canonical identity pointing at the same files; board duplication copies its
arrangement while referencing children. Remove detaches placements; deleteItem
marks metadata deleted across placements; neither removes payloads.

Migration preserves legacy board IDs and stable concept lineage, original folder
bytes, round/revision order, feedback/build history and orphan/raw records in
receipts. Repeated migration does not duplicate items. Rollback can archive the
metadata directory and return to untouched legacy folders; restore complete metadata
to recover subsequent graph-only work. App rollback and metadata rollback are separate.

HTTP additions: GET /api/workspace returns {enabled:false,revision:0} before init,
otherwise full schema 2 snapshot plus enabled:true. GET /api/items/:id returns a
canonical item. GET /api/boards merges home graph summaries with unmigrated legacy
folders (no duplicate migrated cards); full board catalog is in workspace.boards.
GET /api/boards/:id returns a schema 2 snapshot with items keyed by ID when present.
POST /api/operations accepts the raw operation body. PATCH /api/items/:id/review
accepts {patch:{note?,star?},expectedRevision?,operationId?}. POST
/api/workspace/migrate requires explicit {dryRun:boolean}. GET/HEAD
/resources/:rootId/PATH uses named-root realpath/dotfile/symlink containment and media
byte ranges; ordinary relative HTML assets resolve in the same namespace.

Operations: createItem, updateItem, createBoard, updateBoard, updatePlacement, translatePlacements, arrangePlacements, groupOccurrences, ungroupOccurrences, restackOccurrences,
move, pastePlacements, restoreMovement, reference, duplicate, archive, archiveItem, remove, deleteItem, review,
updateWorkspace, addHighlight, removeHighlight. CLI workspace show/op and item show use these same transactions.
resourceRoots change only through the CLI: in a web request (lib/web-request.mjs) applyTransaction refuses any difference
with 403, whatever the operation or route. Imports and migration add only their own fixed folder.
Graph-aware board create/status preserve existing command usage. See
[PROTOCOL.md](docs/PROTOCOL.md#schema-2-workspace) for exact payloads and examples.

Ordinary write endpoints require JSON (1 MB HTTP bound). The dedicated file-import
endpoint accepts bounded multipart data as described below. Both enforce same-origin loopback Host/Origin
checks, and x-tinka-workspace matching live config identity. Absent Origin remains
valid for loopback API tools. Config identity hashes canonical config and boards paths, adding the metadata
path when it differs from the default; this retains default browser namespaces. It is distinct from the durable graph workspaceId. Runtime config
root changes disable writes until restart. Legacy whole-map notes PUT returns 409
once migrated so stale clients cannot overwrite canonical feedback. Legacy notes
GET overlays canonical known-item review on original legacy orphan notes.

Graph live state exposes workspace manifestRevision plus per-item resource revision
hashes independently of metadata updates. Content and relative asset edits trigger
a safe reload offer without replacing an active preview. No remote URL is probed.
Authored numbers (legacy concept `number`, graph item `number` or migrated `legacy.number`) show on tiles and continue inside: reader title and browser title follow sibling stepping, and a child board's top bar shows its owner item's number. Leaving a reader (Escape, ‹ board, ⌥/Ctrl+↑, the path or browser Back) lands on the last viewed tile: if it is not comfortably in view a short pan/zoom brings it to centre (instant with reduced motion), then a brief green pulse marks it; a visible tile keeps the view. Entering a child board from its tile records a session-local return target, so ← Parent or browser Back lands on that board-tile the same way. Only the in-memory view changes. Board-only primary cover/title actions open their child board directly; composites retain content plus an explicit board choice. Grid and Canvas share placements; composite Content/Board views retain sequential
review order. Graph and legacy readers retain previous/next (the header stepper), versions,
notes/star, sizing, standalone links and browser history semantics described below.

Graph collection covers are read-time representations of up to four visible child
placements in review order. They fit complete saved previews, local images or local
HTML viewports, with title fallbacks and a remaining count. Explicit owner previews
win; composites keep primary content. No migration or cover file is generated.
Derived boardCovers accompany workspace, board and live responses. A cover may add an optional bounded `layout` miniature (tile geometry, region tints, type, star, paper and at most 8 image / 4 HTML previews); clients draw it in Home cards and board-tile windows when legible, else the collage. Explicit owner previews still win. Discovery summaries (format 3) carry compact region outlines and board color for Home; old caches rebuild automatically. Local HTML
cover-thumbnail responses (`/frames/items/:id/cover.html`, alias `/api/items/:id/cover-thumbnail`) run render helpers in an opaque-origin inert sandbox and post a fixed ready signal; frames stay invisible over their typed placeholder until it arrives, and at most 12 live miniature frames activate per page;
CSP blocks remote assets, network APIs, forms and frames. Local static dependencies
are fingerprinted with bounded traversal. Every read checks each file's real location, size
and times, and reuses remembered contents only while they are unchanged (bounded, in memory).
Covers use the resource roots of the snapshot they came from, so pictures take no workspace lock. Keyed media DOM
survives geometry/review updates; changed content updates only affected tiles.

In Canvas, dragging a placement onto a visible board card's interior highlights
the valid destination and shows “Move into…” feedback. Release submits one atomic
move from the current board into that child board, then refreshes derived covers.
Pointer position determines the target; overlapping card bounds alone do not.
Self, source, archived and cyclic destinations are excluded using a cached graph;
the transaction store remains authoritative. Escape/pointer cancellation makes no
write. A rejected board drop restores the saved geometry and keeps local review
drafts while reconciling the latest board. Ordinary canvas positioning, resizing
and the keyboard-accessible Move… dialog remain available.
The Parent header link is a drop target only with a resolved entry/unique parent;
drop leaves the current board open and chooses clear destination geometry beside
its containing board. A 450 ms hold on a direct visible cover tile lifts that
child as a labelled proxy, while immediate movement retains whole-card dragging.
No iframe is cloned, activated or reparented. A lifted child can move to the
current canvas at its logical release position, another board or the resolved
parent. Holding/releasing alone, returning to the original collection, Escape,
pointer cancellation, blur and multiple pointers make no operation. Saved covers,
empty collections and nested descendants do not expose hidden selectable tiles.
The optional move targetPosition {x,y} requires source placements and an existing
destination. It anchors the group’s minimum x/y; finite coordinates and all resulting
placements are validated within supported bounds. Membership and geometry commit
together, retaining offsets, dimensions, presentation and relative stacking above
the destination’s existing placements. Results preserve input order, including
multiple references to the same canonical item. Existing operation shapes and
single-placement behavior stay supported.
Dragging a selected card carries all valid selected placements currently rendered
on the board; an unselected card, resize or deliberate held cover child remains
single-placement. Hit testing ignores every moving card, and forbidden destinations
combine the descendants of every selected item. Header returns place the complete
group beside its containing board without navigating. Normal group positioning uses
translatePlacements {boardId,placementIds,dx,dy}; finite supported deltas and every
resulting coordinate are validated before one commit. Optional decorationIds move a
mixed group's drawn elements in the same commit (placementIds may then be empty; free
arrow ends move, attached ends follow) and join that one movement-history entry.
arrangePlacements {boardId,placements?:[{id,x,y}],decorations?:[{id,x,y}]} sets per-object
positions (at least one; unique ids; finite x/y; sizes unchanged; a drawn element's free
arrow ends shift with it) in one commit and one movement-history entry. Canvas drags of
cards, drawn elements and groups, and card/shape resizes, snap edges and centres to other
rendered objects within six screen pixels (also midway between two row/column neighbours),
drawing thin accent guides; ⌘ (Ctrl off macOS) held turns snapping off. With two or more
selected (cards, drawn elements or mixed), the selection bar's (or object bar's) Arrange
menu aligns left/centre/right/top/middle/bottom, distributes (three or more) and tidies the
selection into a ⌈√n⌉-column grid in reading order with 40-unit gaps, anchored at its
top-left; each is one arrangePlacements write. Arrows with an attached end are left out. Canonical items, dimensions,
presentation and z are unchanged. Cancellation/conflicts restore all cards, preserve
selection/drafts and reconcile the latest board. Moving away clears only moved
selection/context; ordinary positioning retains selection. Keyed previews remain
mounted throughout dragging and reconciliation.

Stacking order (`public/stacking.js`, shared by store and browser): placements and
drawn elements share one order. Placement `z` and an optional finite decoration `z`
(±10000000) share one numeric space; a decoration without `z` keeps its former fixed
level (plain region/container 0, text and shapes 1, sticker and line 2), ties put
decorations beneath placements and then array order, so saved boards render
unchanged without migration. A container paints directly beneath its lowest member.
The browser paints each object at its 1-based rank as inline z-index; overlays
(pins 10005/10006, ports 10001, selected-line/sticker lift, drag 100002, copy and
drop layers) stay above content. createItem/createDecoration without explicit z land
on top, beneath existing objects resting on them (more than half inside, at most
half the base's area; arrows and stickers are never bases). Paste, import and
duplicate copies land on top keeping relative order (paste keeps z distances).
`restack:"drop"` on updatePlacement (x/y), translatePlacements and updateDecoration
applies the drop rule after container reflow in the same revision and receipt: the
moved set (containers bring members) rises only if it newly overlaps a non-line
object above it, then sits above everything except objects resting on it. Nudges,
resizes, arrange, selection and style edits never restack. restackOccurrences
{boardId,placementIds?,decorationIds?,to:front|back} (`board.restack`) moves a
selection to the top or bottom keeping relative order, with a movement receipt;
Canvas `]`/`[`, the tile ⋯ menu, shape/region/arrow options panels and any drawing
More menu use it.

Saved Canvas groups use optional board records `{id,placementIds,decorationIds}`
with at least two top-level members and no nested groups. Cmd/Ctrl-G and the
selection controls create or remove one membership record without modifying
member geometry. Picking a visible member expands the selection, and movement
uses the existing occurrence operations. Snap and Arrange use derived bounds.
Group creation, dissolution and membership changes can be replayed through
signed history. A complete occurrence copy receives a new board-local group ID.

Primary mouse/pen dragging on empty Canvas space creates a viewport-clipped
selection box after six screen pixels. Positive intersection selects rendered
outer placements under the current filters, including Archive results; removed,
deleted and unrendered placements are excluded. On Canvas the box also selects drawn
elements (text, stickies, shapes, arrows) by positive intersection, and a plain colored
region only when it encloses it. Cards with drawn elements form one mixed group: a drag
of any member or an arrow key moves it in one translatePlacements (one Undo), ⌘/Ctrl-D
copies it and Delete removes it, each as one Undo step (Delete is one remove with decorationIds);
⌘/Ctrl-A selects both. Drawn elements alone become the whiteboard multi-selection, which
the same keys move, copy and delete. Plain replaces selection, Shift
at pointerdown adds to the original, and empty clicks clear/preserve respectively.
Cancellation, Escape, blur, lost capture and a second pointer restore the original
selection. This gesture makes no operations or geometry/review writes. Card and
selection-circle membership updates use direct DOM synchronization, keeping previews
mounted. The toolbar holds its original visibility during selection; completion
compensates local pan for any toolbar layout shift. Existing refresh guards defer
metadata reconciliation until completion without saving local review drafts.
Unused region interiors accept selection, while the label band (at least 28 screen
pixels) and six screen pixels along the border retain decoration manipulation.
Text/arrows, controls, editable labels, menus, scrollbars, Grid and modal/reader
views are excluded. Touch background pan/pinch and wheel/zoom behavior remain.

Movement history is local to a browser tab and config workspace identity, retained
in sessionStorage across board navigation with at most 50 total undo/redo entries.
WorkspaceClient exposes optional receipt capture while preserving existing result
values. Successful server-authenticated movement inverses are treated as opaque;
restoreMovement returns a reciprocal receipt for the opposite stack; a refused one
(`UNDO_REFUSED`) leaves the list, so it can't block older steps. A request that got no
answer is sent again with the same operation ID, never as a new undo. No receipt is
recorded for failure, cancellation or no-op, and a new eligible movement clears redo.
Eligible changes are placement geometry/resize, arrangePlacements, translatePlacements (including one
atomic selected arrow nudge), source-placement moves to existing boards, pastePlacements, board-placement remove and decoration geometry (an updateDecoration patch with x/y/width/height/from/to: text, shapes, regions and arrows moved, resized, nudged or re-pointed), and every other drawn-element change: createDecoration, removeDecoration, any updateDecoration (text and style too) and updateBoard decoration batches; remove takes optional decorationIds to delete drawn elements in the same commit. The browser groups the writes of one action (a mixed ⌘D, a multi-select edit) into one Undo entry whose receipts undo in reverse order and redo in order. Moves
creating a board, home-only operations and canonical deletion are outside browser movement
history. Movement replay does not roll back canonical content, review or titles. Paste
receipts remove/restore only the new copied identities and arrangements. Replay refreshes
the current revision and latest board without flushing review drafts, then relies on
the server to reject conflicts rather than overwrite them. The server compares and puts
back only the fields the step changed (`lib/undo-step.mjs`), so work by others on the same
board neither blocks a replay nor is touched by it; its reciprocal receipt records what the
replay really changed. See PROTOCOL "Undo beside other people's work".
Cmd/Ctrl-Z and Shift-Cmd/Ctrl-Z replay only outside editing fields/dialogs/readers
and when no pointer gesture or write is active. The Inspector (and top-bar icons) contain dynamically labelled
Undo/Redo controls without adding header actions. Keyed reconciliation retains all
unaffected previews through replay. Right-clicking a native card opens a short menu (Open, Details…, Favorite, Move…, Duplicate, Remove) whose Details… opens the same
right-side Inspector; editable fields and touch context gestures retain
their behavior. Canvas bottom name-bar and title drags share normal thresholds and
selection movement, while title clicks open the item and selection-circle/toolbar/
resize controls retain their independent actions.

Cmd/Ctrl-D duplicates valid rendered selected placements through the existing
pastePlacements transaction without reading/writing the OS clipboard or replacing
the copied buffer. It preserves relative arrangement, dimensions/presentation and
canonical snapshot feedback while creating independent identities using the same
resource files; destination is offset +32 in x/y. New placements become selected
and produce one Undo/Redo receipt. Only the captured pending Cut intent clears
after success; a newer intent survives. Failure leaves the original selection.
Option/Alt-drag starts on a card or drawn element's movable body. It leaves
originals in place and shows lightweight outlines until the same-board drop
saves through `duplicateOccurrences` in one revision with one history receipt.
Cards receive fresh placement IDs for their original canonical items; drawn
elements receive fresh local IDs with selected connector targets remapped.
Escape, pointer cancellation, loss of capture/focus and release outside the
canvas add nothing. No media frames are cloned during the gesture.
Cmd/Ctrl-A selects all rendered cards under current filters, Enter opens only one
selected item, ⌘/Ctrl-K or / opens Navigator, ⌘/Ctrl-I opens the Inspector, F fits the selection then the board when released (held through any pointer press it does not fit); held when a selection box of at least 24 screen pixels is released, F fits what the box selected (Fit selection; none selected leaves the view) and Z zooms to the box itself with Fit selection's 48px margin, up to the canvas maximum, as an instant fit with Back (the box reads Fit N selected / Nothing to fit / Zoom here; a bare Z does nothing else, ⌘/Ctrl-Z stays Undo), Shift-1 fits the board, Shift-2 fits the selection (Shift-1/2/0 match `event.code` Digit1/2/0 and work wherever board keys do), Shift-0 zooms to 100%, M toggles the board map, ⌥←/→ (Ctrl+←/→ on Windows and Linux, `public/board-step.js`) select the previous/next Tinka alone in the opened-Tinka stepper's order and skips (with nothing selected, or when a Tinka was viewed in the opened view after the selection last changed, they continue from the board's current-Tinka cursor: the last Tinka opened or viewed inside, stepped to or selected alone, kept per board in sessionStorage `tinka/<config identity>/<board>/step-cursor`; a cursor Tinka that is gone or filtered out continues from its old place in the order; with no cursor, next starts at the first and previous at the last; the ends stop) and bring it into view with a short glide at the current zoom, zooming out only to fit it with Fit's margin, T / S / D add Text, a Sticky or a Markdown Document at the last board pointer (else the viewport centre), N opens Quick jot (`public/quick-jot.js`: one line per sticky, stacked), E edits the one selected local Markdown document, ⇧⌘/Ctrl-Shift-C copies the board's notes as Markdown (`public/board-notes-export.js`; plain ⌘/Ctrl-C stays Copy), a double-click on empty Canvas space adds Text there, Shift/⌘/Ctrl-click toggles a tile's selection, and ? or the Inspector opens
a Keyboard shortcuts sheet. Native editors, readers, iframes/dialogs and busy or
pointer-gesture guards retain their commands. These selection/navigation shortcuts
make no graph writes; existing Escape/nudge behavior remains.
Clicked controls (Inspector Keyboard shortcuts, Copy selection, Undo/Redo and item
Duplicate) are explicit commands: they yield only to work in progress or an open
modal dialog, never to focus inside the non-modal Inspector. Board keys keep the
focus guard and do not act while focus is in a field or any `[role=dialog]`.

Delete/Backspace removes visible valid selected board placements immediately via
one existing atomic remove operation; key repeat, native editing, reader/dialog,
active gesture and pending-write guards prevent accidental commands. It records
one signed single-board movement-history receipt. Removal tombstones placements
only; canonical review/content/children, resources and other references stay.
Undo/redo restores exact placement IDs, geometry/presentation and review order.
Toolbar removal retains confirmation and shares the same undoable path. Pending
Cut intent is canceled only after successful removal, so following Cmd/Ctrl-Z
restores removal rather than canceling an obsolete Cut. No canonical delete or
resource-file deletion is introduced.

Clipboard uses native copy/cut/paste events outside editing fields, readers/dialogs,
previews and active gestures/writes. The versioned custom MIME is
application/x-tinka-placements+json; text/plain carries TINKA_CLIPBOARD_V1 followed
by a newline and the same JSON. No old in-memory clipboard fallback is used.
The self-contained snapshot is scoped to durable graph workspaceId and captures
visible valid selected placements, canonical metadata (including local review
drafts without writing originals), filtered review order and any selected board's
cached complete layout. Board copy waits for a matching workspace revision before
writing clipboard data. Payload files stay referenced, not duplicated; board copies
shallowly reference existing children. Native clipboard actions remain user driven.

Copy/text/link paste uses one pastePlacements transaction and one opaque history receipt,
including synthesized text/link snapshots. Paste preserves relative offsets,
dimensions/presentation/stacking, picks a bounded (at most 256 candidate) visible
clear position or diagonal offset, clears filters and selects/reveals the new cards.
One exact HTTP(S) URL waits for the bounded metadata lookup before saving once;
failure retains its original address. All other nonempty text becomes note content
with exact newlines, a first-line title, card excerpt and full reader body. Escaping
applies to every title/body/address; remote HTML is never embedded. The complete
HTTP payload is limited conservatively below the 1 MB server bound; large pastes
are rejected without truncation.

Board Cut is deferred: native Cmd/Ctrl-X marks selected active placements without
saving graph data. The versioned one-use intent is scoped to runtime config and
durable workspace IDs in browser localStorage, with a nonce and exact payload.
Web Locks serializes consumption across profile tabs; unsupported browsers fail
closed for Cut while Copy remains available. Paste to another existing board uses
one existing move transaction and signed two-board movement-history receipt,
retaining canonical items/resources/review/children and relative layout. New
destination placement IDs are restored exactly by redo; undo restores original
source IDs. Same-board paste is a no-op retaining intent. Escape, Copy, new Cut
and pending-cut Cmd/Ctrl-Z cancel it. Native text/readers retain ordinary Cut.
Optional move expectedSourcePlacements and expectedSourceReviewOrder compare the
selected placement geometry/presentation/order/archive state atomically. Later
canonical content/review changes are allowed and never rolled back. Unknown
responses retain a stable operation ID and frozen request for same-target retry,
without duplicate history. No new graph token service or clipboard polling exists.

File intake supports clipboard PNG/JPEG/GIF/WebP images and dropped images/PDFs
outside editing fields and readers. Canvas uses the logical cursor, Grid automatic
placement. Native image panels fit the complete original; PDF panels and collection
covers use the browser first-page viewer or an honest filename/open fallback. The
full reader opens original media without a converter/runtime dependency.
POST /api/imports is a dedicated multipart route with JSON metadata and repeated
files fields, the same runtime identity/origin/config guards, required durable
workspaceId, expectedRevision and operationId. Accept 1-20 nonempty files, at most
20 MiB each and 50 MiB total plus 128 KiB envelope overhead; metadata is at most
16 KiB. Ordinary JSON endpoints remain limited to 1 MB. Server format sniffing,
path containment and symlink checks validate the entire batch before one metadata
transaction. Originals live in boardsRoot/imports outside app and workspaceRoot;
the resource root is registered in that same transaction. Every batch has one
undo/redo receipt: placements detach/restore while original files and later review
edits remain. No file deletion, migration or OS clipboard polling is introduced.
Browser QA dispatches synthetic ClipboardEvents/DataTransfer and never reads or
writes the user's OS clipboard.

## Legacy data
Each immediate subfolder with board.json is a board. Slug [a-z0-9][a-z0-9-]*.
board.json: {schemaVersion:1,title,description,createdAt,cover?,legacyNotesKey?}.
cover is an optional board-relative image path, normally assets/cover.svg or assets/cover.png. Recommended 1200x600 (2:1), PNG/JPEG/WebP/SVG. Home displays it as the board card's large image; missing images use the generic paper artwork. Changes to the cover file or metadata refresh the card. The Change cover action generates an agent prompt scoped to this board.
rounds.json: {rounds:[{id,date,number,title,description,concepts:[{id,number,name,category,description,question,hint,tone,kind?,path?,url?,handoff?,dependencies?}]}],revisions:{"round/id":[{id,name,path,kind?,hint}]}}.
Existing concept metadata remains compatible. Default kind html, default path rounds/<round>/<concept>/index.html. kind accepts html,image,markdown,video,pdf. path is board-relative. url optional explicitly configured http(s) preview for independently started apps. handoff optional board-relative README path.
build-state.json and .state/notes.json preserve existing shapes. No executing manifests.

## HTTP
GET / serves public/home.html; /boards/:id/ serves public/board.html.
GET /app/* serves public/*; /boards/:id/files/* serves board files with containment checks.
GET /api/config -> {title,projectLabel,workspaceId,port,portMode,url,boardsRoot,configPath,version,appPath,agentGuidePath,protocolPath}.
GET /api/boards -> {boards:[{id,title,description,createdAt,updatedAt,conceptCount,revisionCount,roundCount,buildingCount,cover?}],errors:[],revision,shellRevision}.
GET /api/boards/:id -> {id,...boardMetadata,rounds,revisions}.
GET /api/search?view=list -> one row per board or item by content change, or entries per board with group=board (lib/recent.mjs; fields in docs/PROTOCOL.md). Graph board responses add response-only changes {items,boards}; changes=0 omits it.
GET /api/boards/:id/live -> existing live.js schema {revision,shellRevision,manifestRevision,concepts:{"round/id":{state,message,revision,updatedAt}}}.
GET/PUT /api/boards/:id/notes -> existing notes map shape.
GET /api/health -> {app:"board-room",version,projectLabel,workspaceId,port,url,configPath,boardsRoot}.
GET /api/update -> read-only update state {installed,version,display,project,agentCommand,policy,lastAttemptAt,checkedAt,lastSuccessfulCheckAt,nextCheckAt,checkFailed,refreshEnabled,latest,notice,install} for the browser notice; POST /api/update/install {version?,consent?:"major"} -> 202 {install:{state:"running",from,to,display,major,startedAt}} after broadcasting SSE updating and starting detached update to the latest release (no NOT_PRISTINE browser block, no --to stale-offer abort, and no extra --major gate on explicit user install; 400 on malformed input; 409 when source checkout, policy === "off", already running, no newer update available, or review / incompatible migration/schemas/runtime); POST /api/update/preference {action:later|check|refresh|policy,policy?} -> 200 updated view; POST /api/update/updating {from?,to?,display?} -> 200 {ok:true} (same-origin loopback + x-tinka-workspace write-guarded SSE updating broadcast used by CLI/installer swaps; lib/update-browser.mjs, public/update-notice.js; see PROTOCOL "Start and update this instance").
POST /api/documents {workspaceId,targetBoardId,targetPosition?,expectedRevision,operationId,title?,text?,width?,height?} creates one Markdown file through the file-import transaction (boardsRoot/imports, one undo/redo receipt; text at most 900,000 bytes, no NUL); PUT /api/documents/:itemId {text,baseRevision?} atomically replaces the bytes of that item's local named-root Markdown resource (regular file whose resolved path ends in .md or .markdown, else 403; resolveResource containment, temp file plus rename, mode kept). baseRevision is "sha256:" plus the lowercase hex SHA-256 of the file bytes the editor loaded (the anchor sourceRevision form); when present and different from the current file it returns 409 {error,currentRevision} and writes nothing; absent, the save is unconditional. Success returns {itemId,resource,bytes,revision,reanchored}: revision is the new file's hash, and the save then re-anchors that item's highlights and text-anchored threads by the document re-anchor rule in one scoped metadata transaction, skipped (no metadata write) when none is anchored or none moves; a re-anchor failure leaves marks for review and reports reanchored null without failing the saved file (lib/documents.mjs, lib/reanchor.mjs, public/board-document.js). Both use the ordinary write guards.
POST /api/boards/:id/pictures {appearance:'light'|'dark',versions?,quick?} -> {supported,pending,again?,pictures:{placementId:{kind,version?,name,widths,moving?,stale?}},waiting?:{placementId:version}}; guarded like a write because asking queues missing pictures. GET /pictures/<name>-320|1024.webp serves one.
GET /api/resource-places?url=/resources/ROOT/PATH|/boards/ID/files/PATH -> {workspace,file,url,places:[{boardId,boardTitle,placementId?,key,itemId?,title,number,revision?,href}]}: read-only, at most 50 active placements whose item content or saved version resolves to the same real file, plus an unmigrated legacy board's own concepts.

Standalone pages: /resources/* and /boards/:id/files/* HTML responses carry Vary: Sec-Fetch-Dest. Only a GET/HEAD with Sec-Fetch-Dest: document, no Range, no ?tinka=off, at most 8 MiB, not UTF-16 and without <meta name="tinka-return" content="off"> gets `<script src="/app/return-mark.js" defer></script>` inserted byte-wise before the last </body> (else appended), with Content-Length recomputed. Iframes (Tinka's previews), curl and agents receive byte-identical files; other types are never changed. public/return-mark.js returns early in any frame, on either opt-out or after Hide (sessionStorage tinka/return-hidden); it renders one closed-shadow custom element fixed at the bottom left (z-index 2147483000, hidden in print), re-attaches when a page replaces its body, follows Tinka's appearance preference, and returns to the place last opened in this browser, else the only place, else offers a chooser. No item IDs are added to resource URLs.
Legacy browsers write notes; schema 2 browsers use validated operations and item review. Bound loopback; every request, read or write, must carry a Host of 127.0.0.1:PORT or localhost:PORT (403 otherwise), so DNS-rebound names cannot read boards, notes or paths. Realpath containment, dotfile block, reject unsafe paths/symlink escapes, origin checks for writes.

Large boards (public/drawn-cards.js, lib/pictures.mjs, public/view-scale.js): on the canvas, `DrawnCards.draws(card, area)` is the one decision about whether a card or a drawing is drawn: `drawn`, `away` (outside the view plus a margin: it keeps its box, focus order and find-in-page, its contents are not rendered) or `folded` (not displayed; the hook for places that close). Boards with at least 8 pages or 40 images also ask this Tinka for small WebP pictures, rendered from the same `/app/item.html` a card shows by the headless browser helper below and named by item, version, viewport, appearance and live stamp. A page shows its picture while it is small, and is the live page from 300 screen px wide once the view rests (at most 12 at once); a page without a picture, a blank one, or one playing sound stays live. Images load the copy nearest their shown size. A changed file is pictured again at once, then at most every 30 s while it keeps changing (`again` says when to ask), ending with its final version. The files a page loaded from outside its own folder are noted beside its picture and checked whenever a board asks, so a changed shared style sheet renews it too. An image that moves (GIF, animated WebP, AVIF or PNG) is still while small and moves from 300 px. A page card keeps its running page or a loaded picture: a page stops only once its picture is loaded, and a loaded picture that no longer holds (its redraw failed) stays until the page shows, a few in view at a time. A card whose picture cannot be loaded at all (its file is gone) is empty until its page starts, so when many are missing at once some cards are empty for a moment. `version` names what was pictured, a page's file version or an image's address; a picture of anything but what the card shows now is never put on it. While a new picture is on its way (`waiting`, `stale`) or an answer fails, the current one stays. After three browser failures in a row the answer is `supported:false` with nothing pending. Markdown, video, PDF, SVG and remote pages, Grid, Home and `?overview` are unchanged. Pictures are a rebuildable cache in `tinka-pictures/` beside the local config (never used if Tinka did not make that folder), at most 400 MB, ignored by Git and never in a board folder, copy or release. Without a browser, or with TINKA_PICTURES=off, every page stays live. Values that counter the zoom are set only on the elements that use them (view-scale.js); do not reintroduce them as inherited properties on the viewport.

`board overview BOARD --out FILE.png [--width 400-8000, default 2400] [--appearance light|dark, default light]` saves one image of a board for sharing. It requires this config's verified running instance, refuses an existing output file or a missing board, and drives an existing Chrome/Chromium/Edge/Brave (CHROMIUM_EXECUTABLE first) headless over --remote-debugging-pipe with a throwaway profile that is removed afterwards; Tinka adds no dependency. It loads `/boards/ID/?overview`: the ordinary board view in Canvas with saved geometry, only the board title above it, no controls, hover tools, notes fields or status; it opens no live stream, sends only GETs (legacy build badges are read once from /live; newer browser-only legacy notes are not saved) and leaves the browser's saved layout unchanged. The page fits the board, waits until on-screen images (in the board and in same-origin preview frames) and those frames have loaded and the resource count holds still (15 s at most), then sets data-overview ready or partial with the board's aspect, content width and title-bar height. The image width is at most --width and no wider than the board at 125% zoom; its height follows the board's shape plus the title bar (0.3–3 times the width, at most 16000 px), and the page refits before capture. One deadline (45 s) bounds every browser call; a navigation error, a page error or a first render that never becomes ready saves nothing. A partial render is still saved, with a warning. The command runs under the app operation lock like other CLI commands.

`item shot ITEM_OR_PLACEMENT --out FILE.png [--board BOARD] [--width 320-2560, default 1280] [--height 200-4000] [--scale 1|2, default 2] [--appearance light|dark]` saves one schema 2 item's own content as a PNG through the same headless browser helper as `board overview` (existing browser, throwaway profile, DevTools pipe, one 45 s deadline, never overwrites, app operation lock). It requires the verified running instance, rejects a missing or deleted item, a missing file (checked with one GET first) and a remote page. HTML resources load at `/resources/ROOT/PATH?tinka=off` (no Back to Tinka mark) at the given CSS width and device scale, wait for load, fonts and images (15 s at most, else a partial warning) and capture beyond the viewport to the page height, at most 4000 CSS px unless --height; a loopback `http(s)://127.0.0.1|localhost|[::1]` app URL loads only when it answers; images load raw and keep their natural size (at most 4000 px a side, and --width when given) at scale 1; Markdown, PDF, video and audio use `/app/media.html` (a saved preview image first for PDF, video and audio), notes and other items `/app/item.html`, both with their reader controls hidden and their height taken from the content; an item that is only a board names the `board overview` command. It prints `Give the user: [Title](link)` first (`/boards/BOARD/#items/PLACEMENT` on the instance's URL, `--board` first, with a count of other boards), then the picture's path and pixel size; `board overview` prints the same two lines for its board.

Changing named tools (`mutating`), `workspace op`, graph `board create` and graph `status` add `link` (and, for several Tinkas, `links`, at most 20) beside `revision`/`result`, built from the config's saved port only after a bounded health check verifies config/boards/runtime identity/version/port/project label: one placement → `/boards/BOARD/#items/PLACEMENT`, or `/boards/CHILD/` when that item is only a board; several on one board → the board plus each item; an item-only change (update, review, vote, highlight, comment on an item) → its active placements on active boards (the given board first, at most 8); board creation → the new board; board-level, decoration, removal, archive and movement-restore changes → the board; item delete/archive → none. An unverified endpoint returns relative linkPath/linkPaths plus startCommand and linkWarning; never repeat the committed change to obtain its link. Inbox reads use the same endpoint identity check for absolute thread links. A link failure never fails the committed change. `/api/operations` responses and stored receipts are unchanged. `workspace.search`, `workspace.recent`, `item.get` and `board.get` add `link` to each result under the same check (`linkPath` with one `startCommand` when unverified); search keeps `url` for the app. `link TARGET…` prints `[Title](link)` for a file (or another `-vNN` of it), title, ID or older Tinka link from the discovery index; a neighbour of an item's file is offered only as a guess, and it fails when nothing is found.

Legacy board and experiment removal controls generate agent prompts with explicit workspace and target identity. Graph organization controls mutate metadata through the validated operation API and never delete resource files. New workspaces and boards start empty; reference content is optional.

## CLI
node cli.mjs project init --project PATH [--boards design/boards] [--label TEXT]
node cli.mjs project instructions --project PATH
node cli.mjs init --config PATH --boards PATH [--port auto|NUMBER] [--label TEXT]
node cli.mjs workspace init|migrate --config PATH [--dry-run|--apply]
node cli.mjs workspace show --config PATH
node cli.mjs workspace op --config PATH --json JSON|--file PATH
node cli.mjs item show ITEM_ID --config PATH
node cli.mjs item shot ITEM_OR_PLACEMENT --config PATH --out FILE.png [--board BOARD] [--width PIXELS] [--height PIXELS] [--scale 1|2] [--appearance light|dark]
node cli.mjs board overview BOARD --config PATH --out FILE.png [--width PIXELS] [--appearance light|dark]
node cli.mjs serve|start|stop --config PATH
node cli.mjs update [now|check|later|status] --config PATH
node cli.mjs update policy notify|auto|off --config PATH
node cli.mjs board create SLUG --config PATH --title TEXT [--description TEXT]
node cli.mjs board guide SLUG --config PATH
node cli.mjs status --config PATH --board SLUG ROUND/CONCEPT building|review|ready|reserved [MESSAGE]
Runtime PID/log belongs alongside config, never in app. Refuse overwrite existing board/config. PID ownership validated through `ps`, or, when `ps` cannot answer, through `GET /api/health?challenge=UUID`, whose `proof` is an HMAC of the challenge, PID, PID namespace and config path keyed by the record's token; an unproven process is never signaled or reused. A server started inside a sandbox records `sandbox:true`; a start outside one replaces it. Where a sandbox refuses a local server, a first install is kept and reported as not started, and an update is refused before the running server or installed app is touched. Every sandbox message ends with one command to run outside it. CLI export optional if time allows; portability is mandatory protocol, not necessarily export tooling.

## Portability
No installed skill is required. The app ships docs/QUICKREF.md (the everyday agent reference that generated TINKA.md points to first), docs/AGENT.md, docs/PROTOCOL.md, docs/BOARD.md and scripts/install.mjs. Legacy board folders carry portable AGENTS.md; board guide adds it to old boards without replacing existing instructions. The separate skill ZIP contains SKILL.md for installing or updating Tinka and locating TINKA.md. Browser prompts identify the selected app and instruction paths directly.

Portable project scaffolding uses visible tinka/project.json {schemaVersion:1,projectLabel,boards,repo} (never version-pinned; no version field, optional projectLabel/name defaulting to project folder basename, and any legacy version key is ignored and stripped automatically on init, update and portable start), with a project-relative boards path, standalone tinka/setup.mjs, tinka/.gitignore, root TINKA.md and a short Tinka-managed block in the project-root AGENTS.md (read by Codex, Claude Code and other agents; created if missing; no other instruction file is written). When loadConfig reads <tinkaDir>/local/config.json on ENOENT and sibling <tinkaDir>/project.json exists, it validates project.json with the same relative-path and symlink containment guards, creates <boards> and <tinkaDir>/local/, and writes <tinkaDir>/local/config.json exclusively ({flag:'wx'}, converging on the winner under EEXIST races) with a random auto port and canonical boardsRoot so pre-installed tinka/app copies work on turn 1 without running setup.mjs; when <tinkaDir>/local/config.json coexists with sibling <tinkaDir>/project.json whose canonical <project>/<boards> differs from canonical config.boardsRoot, loadConfig refuses with an actionable error. Locally installed version metadata lives in git-ignored tinka/app/package.json and tinka/app/INSTALLATION.json. Both AGENTS.md and the Tinka-owned operational section of TINKA.md use <!-- tinka:start … --> and <!-- tinka:end --> markers: setup, installs, updates and portable start refresh tinka/setup.mjs, AGENTS.md between markers, and TINKA.md between markers (converting verbatim earlier unmarked stock sections in place while preserving all project-authored prose outside the markers and line endings; unmatched markers are reported and left unchanged). Boards stay outside tinka/. App tinka/app and machine-specific tinka/local are ignored by default. node tinka/setup.mjs and node tinka-install.mjs --project PATH resolve and install the latest online release (https://tinka.metal-sole.com/version.txt -> HEAD https://github.com/bladnman/tinka/releases/latest redirect -> direct release assets with User-Agent: tinka-updater) and create or retain this machine's absolute config; explicit --zip PATH --checksum PATH installs a local candidate package for smoke testing, and setup.mjs falls back silently to a checksum-verified bundle in tinka/packages/ only if tinka/app is missing and offline. Commit complete boards including disk notes. No registry or previous app is required after checkout. Manual absolute configs and existing dotfolder layouts remain supported; no automatic relocation.

Every experiment is independently owned, uses its target product's vocabulary/layout/behavior, no required host SDK/imports. HTML prototypes run via ordinary static HTTP server rooted at their board, or standalone at experiment folder if all dependencies local. Framework prototypes can provide URL + own start command. Metadata is an adapter outside implementation. Shared assets allowed with explicit dependency/run/handoff documentation; no runtime dependency on application public/ files. Each experiment README.md records purpose, run command/root, file/dependency list, real vs simulated behavior, target-product transfer guidance. Portable means no required board-room server API for experiment functionality. Optional preference messages must safely do nothing when standalone.

## Independent instances

One project owns its config, boards root, runtime record, log, saved port, and browser namespace. There is no runtime registry lookup or cross-project coordination. New configs choose a cryptographically random port in 45000–45999 in auto mode; actual binds try the saved port first (including older saved ports), then distinct random candidates in that range, up to 20 total. Only a successful bind saves a replacement port; start/serve clearly report a collision and the actual URL. Numeric ports and legacy configs are fixed. A config runtime claim precedes binding, so simultaneous starts cannot create two owners. Process stop validates CLI, config and token. Each project uses its own app copy for independent upgrades.

The brand is Tinka; projectLabel is separate; board title is separate. Home shows the mark and the project's name, whose menu holds the folder, Appearance and Archive. Board views and browser titles include the project and board. The board header shows the Tinka mark with a visible Home link, an explicit ← Parent return when a containing board exists, one complete current board title and, at the far left, the Navigator toggle (left is where). The right side holds Find (⌘/Ctrl-K), Undo/Redo, the Inspector toggle and the single primary + Add (right is what). Project identity remains in the Home tooltip and accessible name and browser title. A valid ?from entry context selects the return destination; a sole parent can be used without context, while multiple parents without context offer a chooser. Top-level boards show no parent return. The board Inspector (the former Tools drawer, `#board-info`) opens at the right edge in the item Inspector's pattern, on one 16px edge: the board's identity (name, counts, description), then View (Layout Grid/Canvas, Background), Filter (Favorites, Archive and review filters), Edit, Feedback (Comments, notes export), Appearance, Help (board guide, shortcuts) and the Tinka update section; an item's Inspector replaces it in the same place. Both close on click-away (capture phase) and Escape; only one right-side panel is open at a time. Long current titles wrap to at most two lines rather than forming a truncated breadcrumb chain. Live and notes status float quietly at the lower left; one floating pill at the lower right holds −, the zoom percentage menu (presets, the precise zoom slider synced with pinch and Control/⌘-scroll, Fit board, Fit selection shown only with a selection, and Dots/Grid/Plain), +, Back (after a fit), the board map toggle and Fit. Fit follows the rendered selection: "Fit selection" with a count badge (accessible name "Fit N selected"), then "Fit board" once that selection is framed; with nothing selected it fits the board; ⌥/Alt-click always fits the board; F runs the same cycle. Single-letter keys yield to fields, contenteditable, Navigator search, readers, dialogs, iframes and ⌘/Ctrl/Alt. Fits are instant. Back holds the view from just before the latest fit and restores that exact pan and zoom (a 320 ms glide, instant with reduced motion); any other view change removes it. The board map (`public/board-map.js`, Canvas graph boards only) draws rendered placements and decorations once to one canvas and redraws only on content, selection or theme change; panning moves only its frame. Click/tap jumps at the same zoom, dragging pans, wheel zooms about that spot, and the focused map takes arrows, + / − and Escape; it owns its pointer, wheel and key events. Its header offers Fit N selected, Fit board, Keep solid and Close. It opens by itself at widths above 720 px on boards with at least two things (rendered placements plus decorations other than arrows and stickers) when fitting the board would need less than 75% zoom (`MAP_AUTO_ZOOM`, `mapWantedByBoard` in `canvas-zoom.js`, measured on the whole viewport), otherwise stays closed until opened; until a choice is made the rule is checked again when content changes, never while panning or zooming. The open/closed choice made at desktop widths is browser-local per board (`tinka/<config identity>/<board>/board-map`), and phones start closed. An open map rests at 22% opacity (`data-state="rest"`) without its background, shadow or header and with `pointer-events: none`, so the board under it receives the pointer; the pointer within 16 px for 80 ms makes it solid and interactive (`open`), never while a button is pressed (a card drag, selection box or pan); it fades back 500 ms after the pointer leaves, shows at 70% (`moving`) while the view pans, zooms or fits and for 900 ms after, and stays solid while dragged or keyboard-focused, without hover (`(hover: hover)` false), at widths of 720 px or less, or with Keep solid (browser-local per config, `tinka/<config identity>/board-map-solid`). Reduced motion removes the fades. Fits leave room for the open map at desktop widths, faint or not, so fitted work never sits where the map turns solid as the pointer reaches it. The Canvas tools rail (`#edit-tools`, `installEditTools` in `public/workspace-board.js`: Pointer, Pan · Text, Sticky, Container, Rounded shape, Arrow, Sticker · Comment) starts tucked behind a small Tools handle (`#edit-tools-handle`) in its place; mouse hover or a tap or click opens it, and it tucks right after a drawing tool or Comment is used, 1.2 s after the pointer leaves (2.5 s after a tap; never while hovered, keyboard-focused or while its sticker picker is open), on a press elsewhere and on Escape inside it. A handle that appears under a resting pointer waits for the pointer to leave before hover opens it again. A or the zoom-pill tools button pins the rail open (browser-local `tinka/<config identity>/edit-tools` = `on`; any other saved value now means tucked). V, H, T, S, D, C and N work whether it is open or tucked. On phones the handle and rail sit above an open map. Home and regular-board selection bars keep the count, labeled Arrange and Move when eligible, a three-dot More menu and Clear. More preserves each existing handler and explicit action scope, with Archive/Remove separated at the end; single-item editing/details and grouping are secondary, while drawing-specific styling bars retain their controls. The board selection bar wraps readable, nonshrinking actions across the available canvas width above the footer, staying clear of the zoom controls and map; the drawing dock follows its final wrapped height, and on phones the open map stacks above it. Canvas zoom spans 2%–1000% (`public/canvas-zoom.js`); the slider is logarithmic, and Fit board/Fit selection cap at 125%. Control/⌘-wheel and Chromium trackpad pinch (Control-wheel, deltaY = −100·ln scale) follow the gesture 1:1; Safari gesture events apply each change as a ratio. A pinch over tiles or the board's floating chrome zooms the board about the pointer, never the page; tile previews stay inert and never receive it. An opened Tinka zooms its own canvas the same way (below); open dialogs and Grid keep the browser's own zoom, and once it has magnified the page a pinch back out (Chromium's Control-wheel) stays the browser's everywhere for that whole gesture (`unmagnifies` in canvas.js), so the page can always return to its own size. Chrome controls keep 44px hit areas around 32px visible shapes.

Visual foundation (0.7.0): `public/tokens.css` defines one accent (the mark's green, #536044 light / #a9bb8a dark) for on, selected and primary only; warm neutrals with no blue cast; a warm graphite dark (#2b2c29); e1–e4 elevation; one quiet control family (no container at rest, except an on toggle, the single primary action, a field or a segmented choice); a visible green focus ring for keyboard navigation (a control focused by a click or tap shows none, even after a later key: `public/pointer-focus.js`); AA text contrast in both themes; and `prefers-reduced-motion`. Tiles rest with tonal surfaces, state badges and one independent ⋯ menu; hover, focus or a single selection reveals a floating toolbar over the preview (Open, Comments, Vote only once the item has a vote or its ballot is open, Favorite, ⋯ Actions; Details… keeps Vote) and a corner selection circle, counter-scaled to stay readable at low zoom. Board-tiles render as stacked sheets with a recessed window, a system serif name, "Board · N items" and an Open board cue. Dots/Grid/Plain is a per-board browser-local view preference (`tinka/<config identity>/<board>/canvas-pattern`), Plain until chosen, with faint small dots; it scales and fades with zoom and writes no board data. One relative-date formatter (`public/relative-dates.js`) renders every date as `<time datetime title>` with the exact time on hover and refreshes once a minute.

An opened Tinka (the experiment viewer, `#reader-dialog`, for graph and legacy boards alike) keeps the board's frame. Its header (`#reader-header`, sharing the board header's styles) shows the Navigator toggle, Home, **‹ board** (`#close-reader`, a link to the board that goes up a level; Escape and ⌥/Ctrl+↑ do the same), the Tinka's number and title as a path button (truncating), a **↓ Board · N** chip when the item has its own board, the **‹ n / N ›** stepper fixed at the right end of the title row (just left of the star / Notes / Find group, so title length, the chip, the count and the notes dot never move it), then the shortlist star, Notes, Find and the Inspector toggle; below 1024 px the title, stepper and chip take a second row, and on phones Find folds into the Navigator. The board's Navigator panel moves inside the open Tinka while it is open (`ProjectNavigator.host`), floating rather than docked. The path popover (`public/reader-path.js`) opens on hover after 260 ms, on click (pinned) or on tap, and closes on leave (320 ms), a press outside it and its triggers (including on the content frame, seen as a window blur), Escape or resize: "Where you are" lists Home, the boards above (through the entry `?from=` parent when there is one, else the shortest path; more than three fold into one "… N more" row), this board, this Tinka and its own board; "On BOARD · N" numbers the step sequence; "Also on" lists other boards that show the same item and opens them with `?reveal=`. Rows navigate; arrows move between them. The stepper and keys, on a board and in an opened Tinka, walk `stepSequence` (`public/reading-order.js`): the saved `reviewOrder` when it was set on purpose (`orderIsSet`: it leaves out an active placement or no longer runs in the order of adding, the order of `placements`; nothing extra is saved, so an order set to exactly the order of adding counts as not set), followed by whatever it leaves out; otherwise reading order over the placements the filters show: area by area (container, group, or the smallest region under a Tinka's middle), top to bottom then left to right, and row by row inside each, where a row takes what starts within half a height of its topmost Tinka. Grid's display order and Collection covers do not use it. They skip reserved/building slots and board-only items, stop at either end, and preserve window size (including custom dimensions), light and type settings; the count opens the neighbour list. Keys (`public/reader-keys.js`; platform from `navigator.userAgentData.platform`, else `navigator.platform`): ⌥←/→ on macOS and Ctrl+←/→ on Windows and Linux step; the same modifier with ↑ goes up and with ↓ down into the item's board; [ and ] step; plain ←/→ step while focus is on Tinka's own canvas or chrome (not the content frame, a field, a menu, the path, notes or the Inspector); F switches between Fit width and Fit page as the pill does (below), ⇧1 is Fit width and ⇧2 Fit page, ⇧0 is 100%, + / − zoom (stopping on either fit), ? shows the opened-Tinka key sheet and ⌘/Ctrl-I toggles its Inspector. Inside inputs, textareas, selects and contenteditable none of these act. Same-origin content frames (Tinka's item, media and board files, recursively) forward the arrow chords and ⌘/Ctrl-wheel or Safari gesture zoom they do not handle themselves; cross-origin frames cannot. A pinch belongs to the content that prevents it (`preventDefault`, as with plain scrolling), wherever and however late it listens: `forwardPinches` in canvas.js stops the browser's zoom at once, reads the content's answer after dispatch, and only then zooms the window; once content has taken part of a pinch (events under `STEADY_PAUSE` apart, or one Safari gesture) the rest of it moves nothing else. Content that prevents every wheel without zooming therefore keeps the pinch, and the header, pill, % menu and + / − still zoom it. Frames are covered while they load, not only once loaded. Opening, stepping or choosing a neighbour leaves focus on Tinka's canvas (`#reader-stage`) rather than inside the content. Content that takes focus as it loads (autofocus, a prototype focusing its own canvas) hands it back to the stepper button or canvas (`public/reader-focus.js`) until the person clicks into the content or presses Tab, so the step keys keep working; a click on the header background lands on the canvas. History: opening adds one entry; stepping (buttons, keys, the neighbour list) replaces it; going up and going down add one each; choosing a version adds one; Back and Forward restore them, while view settings, zoom, notes and the path add none. The content window is a sheet on its own canvas (`public/reader-canvas.js`): ⌘/Ctrl-wheel and pinch zoom about the pointer within 2%–1000% (`canvas-zoom.js`), over the canvas, its header, panels and pill, and same-origin content that does not handle it; background drag, wheel over the background or the window's edge (each wheel pan keeps to the gesture's main axis until it pauses 200 ms, `STEADY_PAUSE`, unless Shift is held or the window is at least 1.5 × the stage's width, `STEADY_WIDE`; `ReaderCanvas.steadyWheel`), plain wheel over same-origin content that has nothing to scroll along that movement (`contentScrolls` in reader-canvas.js: no overflowing scroll box or scrolling page in its frames; being at the end of a scroll still counts as scrolling) unless the content prevented it, plain wheel over same-origin content that can scroll no further that way (`contentScrolls` with `further`) while a magnified window still overflows the stage that way (`ReaderCanvas.canPan`), and Space-drag pan, clamped to the resource bounds (a smaller resource stays centered); the page never zooms. HTML opens in Fill (Window size `fill`, `ReaderCanvas.fill`): the window is the whole stage at 100%, pinned top left, less the open Inspector's overlap above 720 px (`reserveRight`), so the page lays out at the real available size and scrolls natively; stage resizes (window, notes, comment panel) and Inspector toggles re-fill it. Opening any Tinka or version (not a reload) chooses Fill for HTML and Fit for other kinds, while Compact/Standard/Wide/Custom carry over. Every zoom on a filled page (keys, pill, menu, slider, wheel, pinch) is the browser's ⌘+ / ⌘− within 25%–500% (`clampFillZoom`): the window's layout size is the fill area divided by the zoom (`fillSize`), drawn at that zoom from the top left, so it still covers the stage, reflows (its media queries see the smaller width) and scrolls natively; stage changes keep the zoom, and opening, stepping and Fill rest at 100%. Fit leaves Fill for the saved-size surface, and Back returns to the filled zoom (`onReturnFill`). Zoom on the saved size or another fixed Window size magnifies it. Fill stores nothing. HTML Fit uses the saved placement viewport, default 1000×720, and images use bounded decoded natural dimensions. The surface has no outer border, padding, shadow or resize corner in Fit. Floating controls overlay it. Documents and unsupported representations retain responsive stage sizing; other sizes keep their true dimensions. The opening view never goes above 100% and opens by kind and shape (`ReaderCanvas.fitMode`, set from the content kind in canvas.js `readerFitMode` through `setFitMode`; `ReaderCanvas.defaultFit`): html, markdown, note, text and url open at Fit width (zoom = min(1, stage width / surface width); a surface taller than the stage at that zoom starts at its top, then pans or scrolls), and image, pdf, video and other kinds at the fit `shapeFit` gives the surface ("width first"): Fit width unless the Fit page zoom (contain, centered) is at least 75% of the Fit width zoom (`WIDTH_FIRST`); a surface no wider than the stage is Fit page unless it is page-like and tall, height ≥ 2.5 × width (`TALL_ASPECT`) with the Fit page zoom under half the Fit width zoom (`TALL_SCALE`), then Fit width. Both are measured on the current surface (while filled, the saved size, `fixedSize`) and stage. PDFs and video take the stage's size, so both fits are equal. `ReaderCanvas.fit(mode)` fits to a chosen `'width'` or `'page'`, past 100% when the stage is larger (bounded only by the canvas zoom range; ⇧0 returns to 100%) (`fitChoice`, cleared by `fit()` and by a new item or version, so each Tinka starts at its own opening fit); `currentFit` is the choice or the default. `fitInUse` is the fit the view shows: the fitted view's, or a fit's zoom reached by − / + or the slider (none while filled or at another zoom). `toggleFit` (the pill and F) switches from the fit in use to the other one (nothing when both zooms are equal) or, with none in use, returns to `currentFit`. `stepZoom` (− / +, 1.25×) stops on the Fit width or Fit page zoom when a step would pass it (not while filled). No item or placement field selects the fit, so an HTML chart opens at its width too. Changing an item or version refits the resource; a delayed image load retains a manually adjusted view. Only same-origin Tinka item/media wrappers are observed for image size, with listeners and observers released on navigation/close. Authored HTML is neither restyled nor measured heuristically. The pill (`.reader-footer .zoom-pill`, the board pill's styles) holds −, the % menu, +, Back (after a fit, as on boards), Fill (HTML only, pressed while filled) and Fit, labelled and iconed Fit width or Fit page by the fit in use (`aria-pressed` while one is), else the fit it returns to; its aria-label and title follow and refresh with the zoom and the stage's shape; there is no map, since an opened Tinka holds one item. The % menu carries 50/100/200%, the zoom slider, both Fit width (⇧1) and Fit page (⇧2) (`data-reader-fit`, each with its zoom in `.fit-zoom` outside Fill; the fit in use is `aria-pressed`), Fill the window (HTML only), Window (Saved size/Compact/Standard/Wide, Custom while set; Saved size keeps the internal size value `fit`) with Version, Light (Paper/Night), Type size and Open standalone. The opened Tinka's Inspector (`#reader-info`) carries its kind, board and position and description, then **Where it lives**: *In a browser tab* (Open standalone, primary, and Copy link; needs Tinka running), *The file itself* (the absolute path from `/api/resource-places`, wrapping, with Copy path; a remote item shows its URL instead) and *On boards* (every placement that uses the same file, including other items, each one a button that goes there). Tinka launches no OS process for it. then Feedback (Comments with its thread count and Vote), Version, Organize (open or add a child board, Edit details, Move, Reference and Feature on a parent), Help (Reload content and Keyboard shortcuts), and Appearance as the System / Light / Dark segmented control. Favorite and Notes are only in the header (the ☆ is titled Favorite). Graph-only actions are omitted on legacy boards. Opening a Tinka records `{board,key,at}` in localStorage `tinka/<config identity>/recent-tinkas` (40 at most) for Back to Tinka. No Add, drag/resize, decoration, background or movement Undo/Redo acts inside an opened Tinka. A changed source offers Reload at the top of the canvas without replacing the current preview; live status and manifest updates refresh the stepper and path in place.

## Project-local updates

Automatic update discovery runs at most once per rolling 24 hours (CHECK_INTERVAL = 24h, 86,400,000ms), reserving lastAttemptAt atomically before network I/O under a dedicated non-blocking .update-check.lock (never unlinked, separate from .app.operation-lock, with Number.isFinite timestamp guards). Offline or failed checks also consume the 24h automatic window rather than retrying every few minutes, never block CLI commands, preserve any already-known newer version offer and lastSuccessfulCheckAt, and never show "Check failed" on the main canvas status bar. Visible Home/board pages trigger unforced refresh on open, foreground return and when due; hidden tabs, off and source checkouts skip automatic checks. GET /api/update remains read-only; POST preference action refresh shares that 24h .update-check.lock window across tabs, while action check forces an immediate metadata-only check. Start reuses a live process only after ownership and health/config/version checks.

Default policy is notify (surfaces "↑ Tinka X.Y available" in the UI and current → latest on start); later snoozes 24h; policy auto installs compatible minor updates automatically (pausing for confirmation only if a major or migration boundary is crossed); policy off disables automatic checks and in-browser update prompts while still permitting manual CLI updates (cli.mjs update [now] or setup.mjs; re-enable Ask first in the Inspector for browser updates). Bare cli.mjs update or update now checks online and installs the latest release; update status is read-only. No daemon/model/registry. State belongs to ignored tinka/local/updates.json for a validated portable app/config pair; manual layouts use CONFIG_PATH.updates.json without relocation. TINKA_UPDATE_FEED names an absolute local release folder used instead of https://tinka.metal-sole.com/version.txt + GitHub releases/latest redirect; no feed path is stored in update state.

lib/update-compatibility.json and published tinka-vVERSION.compatibility.json bind the app ZIP SHA-256 and retain fromVersions (including "1.11.0") so <= 1.11 updaters bridge cleanly, while 1.12+ checks migration, supported config/workspace schemas, runtime and archive digest directly without requiring fromVersions enumeration, NOT_PRISTINE browser blocks, --to stale-offer locks or --major flags on explicit user-requested updates. No implicit data migration.

The browser notice (public/update-notice.js) sits on the board status line and Home's live line with Update now / Later / Install compatible updates automatically, while the board Inspector's Tinka section maps Ask first / Automatic / Off to notify / auto / off. Seamless swap sequence: stage verified archive into .app.stage-*, run a pre-flight boot check before stopping the running server, broadcast event: updating over /api/events SSE so all open browser tabs and same-origin Markdown editor iframes (workspace.js, board-document.js, document-editor.js) hold and idempotently retry writes via shared window.top.__tinkaWritesReady without "Reconnecting…" flicker, drain and stop the verified owned server cleanly (cleaning up stale dead .pid.json and foreground serve records, 11s stop timeout aligned with 10s request drain), swap tinka/app atomically while always saving .app.backup-*, rebind the exact saved port (retrying up to 2s across TIME_WAIT so auto configs do not hop ports), verify /api/health (rolling back to .app.backup-* and recovering old service on failure; stopped probes restore exact config bytes), reconnect inbox --watch automatically, and refresh portable tinka/setup.mjs, AGENTS.md markers, TINKA.md markers and pinless tinka/project.json (both on start and once asynchronously after serve ready so any trailing version write from a <= 1.11 parent updater is stripped). Refresh failure is a warning, never a failed start or update; manual layouts are never written, and no Git commit is created automatically. Once pending saves flush and the swapped server answers, the initiating tab reloads automatically preserving canvas zoom/pan/round/open item, while other open tabs or background CLI updates show "Tinka X.Y updated · Refresh".

Boards on Home appear last-changed first by default, including graph and legacy
boards together. In a board's Grid, Board order (the default) places nested board cards by the child board’s creation date within
each retained round, sorting only among board-card slots. Other items, Canvas
geometry, saved review order and reader comparison order stay intact. Renames,
notes and edits do not change this display order. Equal dates retain source order;
boards with missing or invalid dates follow dated boards in source order.

## Whiteboard, source review and push additions

Simple whiteboard UI uses the existing text/region/line model and shared logical
resolver: rectangle/rounded/diamond/ellipse regions, sticky preset, four target
ports, paired attached/free endpoints and midpoint text labels. Selected arrows
expose Straight, Elbow and Curve directly. New Canvas arrows start curved.
A selected curve has a draggable midpoint with one optional signed board-unit
`bend` value. Prior curves without that value retain their path. Arrow strokes
accept the named presets or an integer from 1 to 100 board units. Numeric width
affects the shaft, heads, hit area and fit bounds. Temporary card and decoration
geometry drives connectors and relative feedback pins through the
same pure helpers without remounting card media. Attached whole-line movement
preserves its endpoint objects. Endpoint handles can reconnect or leave a
resolved free point. Scoped decoration mutations preserve peers. Decoration
changes all join movement Undo/Redo: geometry, text, style, creation and removal.

Point feedback optionally adds normalized relative:{x,y} within one placement or
decoration; saved board x/y remains the creation fallback. Read results derive
anchorPoint:{x,y,detached,fallback}; target archive/removal/missing state does not
rewrite threads. Anchors without relative retain fixed x/y. Detached point
fallback is the original location, distinct from connector last-resolved fallback.

Named-root Markdown panels/readers share the browser/Node parser and text model.
Raw HTML is literal. Rendered text normalizes Unicode whitespace/line endings for
UTF-16 selection offsets, excluding controls/images; inline text retains exact
stored offsets. Raw byte SHA-256 revisions are independent from normalized text.
Quote/context/revision matching yields matched/uncertain/stale/unverified/detached
without rewriting anchors or selecting ambiguous duplicates. Safe local source
checks are regular-file/no-follow, fixed 2 MiB, race-aware and per-query memoized.
Only confidently matched same-source quotes get marks. Reader Contents, relative
source attribution and explicit reload reuse the authoritative source. Same-origin
exact-frame/canonical-item checks restrict current-document selection relays;
historical variants decline annotation creation.

Project-local SSE /api/events is runtime-identity guarded, watcher-driven and
instance-owned. Home invalidations and existing board snapshots resync every
connection, including reconnect/visibility/online return. A hidden tab closes its stream
after its first sync and reconnects when shown. Healthy 15s heartbeats
read no files; 850ms event coalescing shares builds per subscribed board, boards
build concurrently, and a new subscriber skips the coalescing delay. Resource
stamps are stat-only (size, mtime, ctime, inode): the file itself, or an HTML/Markdown page's directory. Limits:
128 streams; the slow-client guard checks 256KiB queued output before each
frame/heartbeat, so one snapshot may exceed it until the next check. Metadata
events refresh all subscribed board channels. fs.watch remains best effort.
Failed watcher/snapshot paths use
bounded 1.5–30s retries and visible reconnecting state. No routine browser polling,
healthy periodic body rescans, persisted event log, remote collaboration or
account authentication is implied. Pending updates defer through gestures, open editors
(not the comment card, which updates in place around its composer) and
writes, preserve review drafts and mounted previews, and offer active-source
reload; before an in-place backend swap stops the server, `/api/events` broadcasts `event: updating` so open tabs and Markdown iframes hold writes without `"Reconnecting…"` flicker. Closing the last stream releases watchers/timers; server shutdown ends
streams. Existing JSON/tool reads remain supported.

All additions remain schema2 and require no installation migration. Older apps
may reject/ignore new shape/endpoint/relative-anchor/vote fields or thread files;
retained bytes alone do not establish usability after app rollback. Back up the
complete authoritative data/resources/config and app before replacement, and
restore with a compatible app. Source/package/installed/live identity, rendered
behavior, human acceptance and publication are separate evidence gates.

## Focused editing and persistent marks

The shared interaction module provides scoped, pending-guarded form and autosave
flush mechanics: Cmd/Ctrl+Enter commits, plain Enter remains multiline, IME/held
keys cannot post, and validation belongs to each editor. Empty note/sticky/label
clears are valid. Failed saves preserve drafts and click-away focus. Native sticky
text sessions survive keyed reconciliation; placement selection clears decoration
connection state. Attached line body drag preserves endpoints; Reverse swaps full
endpoint objects and Detach captures the current resolved point.

Small saved cards retain their geometry and expose overflow actions through More
and viewport selection controls. Compact Markdown is a readable excerpt. Comments
and ballots use compact controls, with ordinary item voting retained. Document
comments mount inside the reader, preserving source/frame/variant and selected
passage through narrow reflow. The innermost active editor handles Escape first. In Text and Sticky editing Escape commits the typed text; the Cancel control discards it. Their rendered text uses a safe Markdown subset (`public/deco-format.js`: bold, italic, code, lists, checkboxes, headings) built only from text nodes or escaped strings.

Comment tool (1.1, lib/feedback.mjs, lib/inbox.mjs): threads add optional `status` open|sent|working|addressed|question|resolved (absent: derived from `resolved`, which stays as the alias), `statusHistory[{status,actor?,at,note?}]` (≤200), `to:{kind:agent|human,id?}`, `refs[{kind:item|placement|decoration|board,id,boardId?,label}]` (≤20; boardId required for placement/decoration) on comments and replies, reply `changes` (refs plus note), `targetLabel` snapshotted at creation (computed from the anchor target unless supplied), author-only `editedAt/editHistory` (≤50) and `deletedAt/deletedBy` that keep the message on disk, and `updatedRevision`. setCommentStatus (`feedback.setStatus {threadId,actor,status?,to?|null,note?}`), editComment (`feedback.edit`) and deleteComment (`feedback.delete`) are scoped operations; resolveComment takes an optional actor. An agent actor may not set resolved or open on a human-authored thread (403); humans may set any status; a no-op status/addressee change commits nothing. A human reply on a question/addressed thread addressed to an agent moves it to sent. feedback.list adds filters status (one or list), to, toId, authorKind, updatedAfter, includeHistory and includeDeleted, and a `since` position ((updatedRevision,id), start with "") returning `nextSince` that unrelated writes never invalidate; summaries add status, to, refs, targetLabel, lastAuthor and updatedRevision; refs and changes report exists, state (active/archived/removed/deleted/missing) and currentLabel; deleted bodies are blank without includeHistory, and a deleted root with no live replies hides the thread unless includeDeleted. The feedback index format is version 2 (older buckets rebuild). `inbox --config PATH [--brief] [--since TOKEN] [--actor ID] [--json]` and the read-only `feedback.inbox` tool read thread files without the workspace or app lock and write no metadata: they list threads that are sent, open and addressed to the agent, or have a person's reply after the agent's last message, skipping threads for people or another named agent; `--brief` prints one line or nothing and never moves the position; a full run saves the actor's position in `.inbox-state.json` beside the config. Generated TINKA.md has a "Comments for you" section pointing agents at the inbox.

Comment reads, live pickup and anchors: feedback.list, GET /api/feedback, highlight.list and the inbox read through `readStoreSnapshot` (lib/store.mjs): no workspace lock, no journal recovery and no writes (not even directories); a pending journal is read as committed. The feedback index is written only by commits that write threads (commitStore) and by workspace.rebuildIndex; reads verify only the threads their query can return (one directory listing for membership) and compute stale or missing summaries in memory. GET /api/inbox?actor&since&wait(0–300)&label long-polls through one shared filesystem watch on threads/ (lib/inbox-wait.mjs) and records the actor as watching while held plus 20 s grace; GET /api/agents returns {watching:[{actor:{id,label?},since}]}, and /api/events sends `presence` with that body on connect and on change. `inbox --watch [--timeout S] [--label TEXT]` uses that long-poll when this config's server is running and healthy (reconnecting automatically across in-place backend updates), else a filesystem watch; it prints the brief line plus one line per thread, saves the position and exits 0, or exits 0 silently at timeout. Arrow anchors `{kind:"decoration",decorationId,along 0–1,offset? (|offset|≤10000, left of travel),x,y}` need a line decoration and resolve along its drawn path for any route (public/feedback-geometry.js resolveCommentPoint, alongAnchorAt), falling back to x/y when the line is gone. repinComment (feedback.repin {threadId,actor,anchor,targetLabel?}) moves a point or arrow pin to a live target on its board, moves itemId with a placement target (else removes it), snapshots the target label and appends `anchorHistory[{anchor,targetLabel?,actor,at}]` (≤50); any human may re-pin, an agent only threads it wrote (403); text comments are not re-pinned.

Optional canonical review.highlights stores bounded bodyless marks, independent
of thread files, using the existing author/text-anchor model. Fixed yellow, max 200
and 256 KiB per item. Add/list/remove tools and addHighlight/removeHighlight operations
use scoped transactions and compact ID receipts. Current source facts are checked
at creation; list reports existing source matcher status without returning source
bodies. Changed SHA never paints from stale facts. Document re-anchoring: a saved text anchor follows its exact quote in the new rendered text when it can be placed without guessing. A quote that occurs exactly once moves there whatever its context; among several occurrences, the only one whose saved prefix and suffix both match exactly wins, else the one with the most matching context characters (prefix matched backwards plus suffix matched forwards, at least one) wins if strictly ahead of every other. The anchor takes the new start/end/sourceRevision and the 96-character context around its new place (the quote is unchanged), and the record's `reanchored` history gains `{from,to,start,end,at}` (at most 20). An edited or missing quote, a tie, or a legacy text model is never retargeted and reports uncertain/stale for review. Listing never writes: a mark that relocates under this rule lists as matched with a computed currentAnchor while its stored anchor is unchanged; a save through PUT /api/documents or document.reanchor (CLI/tool, mutating, nothing written when nothing moves) persists it. Threads share the rule and history. Remove is metadata-only/idempotent;
references share marks and item duplicates snapshot independent maps. Existing
note/star/vote fields survive all highlight mutations and vice versa. Compact
Home/graph/discovery remain review-free; targeted board snapshots keep full review
for synchronous copy parity and therefore have bounded per-item fan-out cost.
No schema migration is performed; older app usability is not guaranteed.

Bounded simple pipe tables share DOM/backend extraction (16 columns/200 rows).
New Markdown anchors identify markdown-v2 independently of raw-byte SHA. Existing
missing-model anchors retain matched status where extraction agrees; changed
table extraction is conservatively uncertain/stale without anchor rewrite/paint.
Unknown stored models are unverified. Current highlight creation enriches model
facts once and rejects legacy exact facts against changed table extraction.

Only append comment/reply/highlight browser writes may retry one machine-identified
scoped global-revision rejection. Semantic payload and operationId stay fixed;
expectedRevision alone refreshes from the locked response. Actual source/target
conflicts retain the originating draft/error and are not automatically retried.
Unknown write acknowledgments preserve the attempt identity for deliberate replay.
Existing text/geometry/review replacement conflicts remain protected. A released
Canvas drag (placement position/resize, group translation, decoration geometry,
drops into a board or onto Parent, a lifted cover child) keeps its released
geometry rendered and live reconciliation deferred until its save settles; it also
ends the resting view. A drawn port arrow stays visible until its saved arrow
replaces it. Browser arrangement actions survive an unrelated revision change:
when one is rejected only for the machine-identified global revision, the same
operation and operationId are resubmitted once, and only when every target still
has the exact state the action started from. Drags, board/Parent drops and cover
lifts re-read the source board and compare each moved placement's active state
and geometry. Keyboard nudges, tile and decoration resizing compare the placement
geometry or complete decoration they read; a port arrow
compares the geometry of its attached endpoint targets. Undo/redo resubmits its
signed receipt, whose changed fields the server checks again under the same lock. Real conflicts still reject: any change to those targets keeps the
rejection, its visible rollback or notice and the latest-board reconcile.


Featured parent placements use an atomic, parent-validated reference operation
and retain item identity, original geometry and canonical note/star. Their local
presentation records the source board, supplies a source link and supports the
existing signed undo/redo receipt. Source membership and parent layout are not
automatically synchronized. Tinka appearance offers system, light and dark
browser-local preferences across Home and board chrome; embedded work retains its
own appearance. Existing project guides and board geometry are not overwritten.

Project Navigator ("Recent and find") is a read-only, non-modal side panel at the left of Home and every board. Hovering its toggle for 160 ms peeks without taking focus; a click, typing, ⌘/Ctrl-K, / or Find holds it; the pin docks it (browser-local per workspace). Its views are Recent (the boards read last in this browser, with Enter in the empty search field for the first; then one row per board, a run of changes in place), Everything you opened, This board and All boards; search matches every word in names, descriptions, places and drawn text, and This board dims the rest without hiding or moving a card. The board emits `tinka:selection {boardId, placementIds}` on every selection change and This board lights those rows. Cards on a board carry one changed-date tag, and boards on Home a date under their name, from the server's `changes`/`changed`, never from `updatedAt`. Rules: docs/PROTOCOL.md, "Project Navigator" and "Dates on cards and sorting".

What a person read stays in their browser: one kept place per board (`public/kept-place.js`), never sent, never written to a board, item, thread or workspace file. A board opens at that place unless its address names something; a note that cannot be read never keeps a board from opening. Home shows the last three boards read at that place, each board once on the page, and everything that is not in sight is at most two presses away. Rules: docs/PROTOCOL.md, "Where you were".

A board is renamed where its name stands (`public/rename-board.js`): the board's title and, when both read the same, its owner item's, each a guarded write with the name that was on screen; Undo is offered in the notice.

Graph Home uses the board's selection language: a corner selection circle, green ring and check, Shift/⌘/Ctrl-click, a marquee on empty Home space (mouse/pen) and one floating selection bar carrying Home's existing bulk actions. Selection makes no writes.
It projects `/api/workspace?view=graph&covers=0` into a finite expandable board
index, preserves shared parents and current entry ancestry, and uses paginated
`/api/search` for names/descriptions with whole-project/direct/recursive scope.
It does not filter the canvas or mutate workspace data. Result locations carry
exact placement IDs in a `reveal` query; the board clears in-memory filters,
selects/focuses/announces the active placement and centers it at useful zoom.
Responsive resizing retains that target until user navigation resumes. Geometry
and saved layout choice remain unchanged; Back restores the origin viewport.
Legacy board names are discoverable; legacy experiment content is not indexed.

Tile surfaces use opaque tonal stone in Light and green-stone in Dark, with
14-unit host insets and no decorative resting outline. Native explicit paper,
board color, ink, fills and strokes derive theme counterparts without rewriting
their stored colors. Native foreground contrast uses sampled board and overlapping
native surfaces. Authored preview content retains its own appearance. Dots fade substantially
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

Guarded common saves (`lib/guarded-write.mjs`) add a fail-closed
`{type:"guarded",operationId,operation,baseline:{version:1,facts}}` envelope and
`workspace.guarded` tool. The inner operation has no retry ID or expectedRevision.
Graph and scoped transactions share exact outer retry identity and fact comparison
under their existing lock; replay precedes current guard comparison. Server-derived
minimum fields cover updateBoard title/description/reviewOrder/background, updateItem
scalar details and the content/preview/revisions/build group, review note/star and
comment edit/delete/status/resolve. Unsupported operations reject. Facts identify
board/item/comment fields with explicit presence and value; documented read defaults
normalize, while absence and null remain distinct. Missing facts never weaken a
patch. Ordinary targeted responses provide baseline data without a new read request.
Guarded fact conflicts, invalid baselines and busy locks have distinct machine codes;
legacy revision conflicts retain WORKSPACE_REVISION_CHANGED. Guarded no-op comment
status handling validates replay/guards inside the scoped transaction before
returning unchanged; legacy status no-ops retain their existing early response. Old operation/tool contracts remain available and older
servers reject the new type/tool without executing an unguarded replacement. See
PROTOCOL "Guarded common saves" for the wire fields and recovery behavior.


Structural guarded saves add explicit baseline version 2 using one pure
`public/structural-guard.js` projection shared by browser and `lib/guarded-write.mjs`.
Modern read responses identify full board versus compact identity projections;
missing collections in old/compact snapshots cannot establish empty dependencies.
The locked transaction compares touched placements/drawings plus connected arrow,
container and group dependencies, canonical lifecycle/child ownership, and resource
root registrations used by copies. A plain edit or move needs only its targets, the fields
it writes and, for a move, the same container and group; every other operation needs the
whole projection. A linear adjacency/queue walk bounds relation
traversal; explicit drop/restack operations guard their board-wide side effects.
Geometry stays independent of canonical content/review edits, while shared-item
archive/delete and topology changes conflict. No graph schema migration or new
runtime service is introduced. Graph load/clone/validation remains the existing
full-graph transaction; the new guard does not claim a scoped graph write engine.
That validation also runs its checks on the state before the write: entries they refuse
there come from a newer Tinka and must leave the write byte for byte unchanged, unless
the operation deletes exactly that thing or undo returns it (`lib/leave-alone.mjs`,
PROTOCOL "Things a newer Tinka saved").

Covered operations and strict fallbacks are enumerated in PROTOCOL "Guarded
structural edits". Canonical duplicate/archive/delete, board creation, new-board/
Home moves and workspace settings retain strict frozen expectedRevision in modern
clients. Unsupported, incomplete and oversized projections choose that path before
dispatch; a rejected guarded write never downgrades or refreshes a global watermark.
Existing signed movement receipts preserve Undo/Redo and exact retry identity.
Guarded file/document creation uses explicit `type:"guardedImport"` plus version 2
baseline metadata, retaining operationId without expectedRevision. All target,
metadata and batch file validation precedes resource writes; the existing retained
originals policy on interrupted I/O remains. Old transports reject this additive
shape. The common version 1 contract and legacy raw operation behavior remain.
Scoped common guards and their actions reuse independent clones of one clean
per-document locked snapshot, avoiding a duplicate cached stat without changing
canonical reads, lock ownership or journal recovery.

Home's optional workspace-owned `homeLayout` stores board-card x/y/width/height without changing `homeBoardIds` or creating graph placements. The responsive Grid remains the default for an unsaved project; Arrange is discoverable from its active multi-selection and enters Canvas, with saved dragging/nudging and geometry-only Undo/Redo. Shared `public/arrange.js` supplies the same calculations and menu as normal boards. Home uses strict actual-read revision saves via `updateWorkspace`; stale attempts fail closed without an updated-watermark retry. Grid and old readers preserve the optional geometry. See PROTOCOL "Home card arrangement" for bounds and exclusions.

Home and board selection bars hug their rendered controls at every viewport width; the available viewport/canvas width clamps that intrinsic size, and controls wrap only when they no longer fit.
