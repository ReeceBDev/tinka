# Tinka quick reference

Enough for everyday board work; read the full guides only for the tasks at the
end. Paths are the portable layout, run from the project root; if `TINKA.md`
names others, use those.

## 1. Start and verify

```sh
node tinka/app/cli.mjs start --config tinka/local/config.json
```

Run it whenever you return to boards, even if an old URL answers; use the URL
it prints. When it says the address is checked, no further check is needed;
otherwise check that `URL/api/health` shows this project's `configPath`,
`boardsRoot` and `projectLabel`. If start moved to a new port, tell the user.
Never stop or reconfigure another instance. Offer an announced update in one
sentence; never set `update policy auto` without consent.

If a Tinka command says it runs inside a sandbox, or that a sandbox refused something,
run the command it names outside the sandbox: ask for permission with the plain
question it gives, or ask the person to run it in their own terminal. Never answer with
a foreground `serve` in the sandbox; it stops when your command or turn ends.

Always give the person the address start printed, with any returned `linkPath` added.
If you could not check it from inside the sandbox, say so; never leave it out.
If Tinka still runs inside the sandbox, say that the address can stop working, and
give the command too.

If `node` fails or prints nothing, use the full path of a v22+ one:
`find ~/.nvm /opt/homebrew/bin /usr/local/bin -path '*bin/node'`.

## 2. Calling tools

```sh
node tinka/app/cli.mjs tools call NAME --config tinka/local/config.json --json '{...}'
node tinka/app/cli.mjs tools describe NAME
```

Below, `NAME {json}` means that call (`--file payload.json` also works). Avoid
plain `tools list` (about 200 KB). Changing calls return `link` (`links` for
several items): give the user the link to exactly what changed, and again whenever
you mention it later: `node tinka/app/cli.mjs link FILE_OR_TITLE --config
tinka/local/config.json`. Searches carry it too. A `linkPath`
with `startCommand` means it saved but needs a verified URL: run `startCommand`,
check health, prefix `linkPath` with the printed URL.

## 3. Find or create a board

```
workspace.search {"query":"pricing","kind":"boards","limit":10}
board.get        {"boardId":"pricing-review"}
board.create     {"id":"pricing-review","title":"Pricing review"}
```

Use the board the user or project names, or the one holding related work. Add
`"parentBoardId"` to nest. Use this tool, not the CLI `board create` (in a new
project that makes a legacy folder). New boards have no `AGENTS.md`; read one only if it exists.

## 4. Register where files live (once)

Save work in the project (never temp, the app or `.tinka`) and register its
folder, relative to `design/boards/.tinka`:

```
workspace.update {"patch":{"resourceRoots":{"renders":{"path":"../../../renders"}}}}
```

Roots are added to existing ones; never reuse a root ID for another folder.
List them (read only):
`node -e 'console.log(require("./design/boards/.tinka/workspace.json").resourceRoots)'`

## 5. Add an item (real work only)

Adding to a board? [KINDS.md](KINDS.md) says where it goes.

```
item.create {"boardId":"pricing-review",
 "item":{"id":"pricing-a","title":"Pricing A",
  "content":{"kind":"html","resource":{"rootId":"renders","path":"pricing/pricing-a-v01.html"}},
  "build":{"state":"review","message":"Ready for review."}},
 "placement":{"x":0,"y":0,"width":1028,"height":774,
  "presentation":{"mode":"panel","viewport":{"width":1000,"height":720}}}}
```

Result: `{"revision","result":{"itemId","boardId","placementIds"},"link"}`.

- Always pass `boardId`, or the item lands on no board.
- Still making it? Add it now with its final `placement`, no `content`, and
  `"build":{"state":"building","message":"Ready in ten minutes."}`: the tile keeps its
  place and says "In progress"; `item.update` its `content` and `build` when done.
- `kind`: `html`, `image`, `pdf`, `markdown`, `video`, `audio`, `file`, or `url`
  with `"url":"https://…"` instead of `resource`. Title-only ideas need none.
- Visual kinds default to 720 × 560. For a detailed design, declare its viewport
  and make the placement 28 wider and 54 taller to show it at full size; leave
  40–60 units between neighbours.
- A live page has Tinka's rights. Ask before adding someone else's page.
- Set your own `id`: a retry then fails with 409 instead of duplicating.
- Up to 20 images or PDFs per call (copied to `imports/`, IDs assigned):
  `files.import {"workspaceId":"W","targetBoardId":"B","targetPosition":{"x":0,"y":0},"paths":["/abs/a.png"],"operationId":"import-1","expectedRevision":N}`;
  `W` and `N` come from `workspace.view {"view":"header"}`.

## 6. Status

New items are `ready` unless you say otherwise. Keep it truthful:

```sh
node tinka/app/cli.mjs status --config tinka/local/config.json --board BOARD ITEM_ID building "Message"
```

The CLI takes `reserved`, `building`, `review`, `ready`. `item.update
{"itemId":"I","patch":{"build":{"state":"blocked","message":"…"}}}` also takes
`draft`, `complete`, `blocked`. `reserved`: slot claimed. `building`: in
progress. `review`: runnable, needs evaluation. `ready`: evaluated. Reserved and
building items cannot be opened; covers show only their title.

## 7. Thinking together on a board

**Open it yourself** once a brainstorm, plan or choice has two or three ideas worth keeping. Don't wait to be asked, don't ask. First look for a board on this subject (section 3). Not for quick questions, or if the user said no.

**It is a picture of where the thinking stands, not notes of the talk:**
1. **The big sentence**, two lines, under 32 characters each, in your words. It names the subject, so a stranger understands. Start with the problem, as below. Change it when the thinking turns, not at each remark.
2. **One picture** of what it says.
3. **Up to three points:** a claim as heading, then one or two short lines. Guesses go here.
4. **Still open:** every question the user raised, most pressing first, until the user answers it. Your advice is not their answer, and a new decision doesn't remove it.
5. **Decided:** only what the user said is decided ("let's do it"). Liking is not deciding. Until then, no box.

**Whose words.** *"Italics and quotation marks"* hold the user's exact words, with … where you cut. Put some on every board, plans too.

**Make the picture** without being asked, in the background: first put the words up and reply with the link.
1. Check your tools and skills for an image maker. If there is one, use it: scene, people, light, "no words in the picture", nothing private.
2. If none: a real photo or screenshot from the project.
3. If neither: your own SVG in HTML, 972 × 648, big solid shapes.

Look before placing it. Title a made one "… (drawn)".

**Pick the shape:**
- **An idea:** the calls below.
- **A choice:** no points; a column per option, `x` 0, 760, 1520, `width` 680: picture at `y` 400, `height` 486; text at `y` 920: name, gains, costs. Boxes at `y` 1400. Once one is chosen, make it an idea: remove the others; one point says why.
- **A plan:** no points; up to four steps, `x` 0, 560, 1120, 1680, `y` 400, `width` 500, only the current one filled, DARK. Picture at `x` 0, `y` 920; open and decided at `x` 1080, `y` 920 and 1320.

DARK and BRIGHT are strong `"#rrggbb"` colors from the subject, never pale or nearly black. Register the picture's folder (section 4).

```
board.create {"id":"tools","title":"A tool library"}
text.create {"boardId":"tools","id":"big","x":0,"y":0,"width":2200,"textSize":120,"text":"Everyone owns a drill.\nNobody lends one."}
text.create {"boardId":"tools","id":"points","x":0,"y":400,"width":1120,"textSize":42,"textFace":"sans","text":"## It's the asking\n*\"You feel like you owe them something.\"*\n\n## A hall didn't work\nFull of tools, and nobody went.\n\n## It could come to you\n*\"Like an ice cream van.\"*"}
item.create {"boardId":"tools","item":{"id":"stall","title":"The stall (drawn)","content":{"kind":"image","resource":{"rootId":"renders","path":"stall.png"}}},"placement":{"x":1200,"y":400,"width":1000,"height":702,"presentation":{"mode":"panel","viewport":{"width":972,"height":648}}}}
text.create {"boardId":"tools","id":"open","x":0,"y":1240,"width":1120,"textSize":42,"textFace":"sans","textFill":BRIGHT,"color":"#1E1A10","textBorder":null,"textPadding":36,"text":"**Still open: how do we lend a ladder?**"}
```

Once something is decided, add `decided` likewise, "**Decided: …**": `x` 1200, `width` 1000, DARK, ink `#FFFFFF`.

**Keep it true.** Before you reply, replace what no longer holds: `decoration.update {"boardId":"tools","decorationId":"points","patch":{"text":"…"}}`. The picture and its title must match the big sentence: `item.update {"itemId":"stall","patch":{"title":"…","content":{…}}}`. A plain true picture, or none (`placement.remove`), beats a fine false one.

**Most replies don't mention the board:** only the first, and when the big sentence changes, with its link.

**A point that outgrows two lines** gets its own board (`"parentBoardId"`). Move its tile off your heading, to `y` 1800.

**Look** at a `board overview` (section 11) after big changes. If you can't read it all, cut words.

**Never:** a sticky per remark, text under 40, overlaps, decorative emoji.

## 8. Drawing on the board

Short labels beside real work go here; for thinking, use section 7. Colors are
`palette:NAME` (such as `sage`, `gold`, `blue`) or
`#rrggbb`. Give an `id` to anything you will connect or edit.

```
text.create   {"boardId":"B","id":"intro","text":"## Round 1\n- [ ] Check phone width","x":0,"y":-200}
sticky.create {"boardId":"B","id":"note-1","text":"Review A first.","x":0,"y":800}
arrow.create  {"boardId":"B","from":{"decorationId":"note-1","side":"right"},"to":{"placementId":"P","side":"left"},"text":"Start here"}
```

Omit text `height`. Arrow ends are `{x,y}` or a side of a drawing or placement
(a `placementIds` entry, not an item ID). Also `sticker.create {"boardId","emoji","x","y"}`,
`region.create {"boardId","text","x","y","width","height"}`, `shape.create
{"boardId","shape":"diamond","text","x","y"}` (or `rounded`, `ellipse`,
`rectangle`), `container.create {"boardId","x","y","layout":"grid","children"}`.
Edit with `decoration.update {"boardId","decorationId","patch"}` or
`decoration.remove`; move many with `placement.arrange
{"boardId","placements":[{"id","x","y"}],"decorations":[{"id","x","y"}]}`.

## 9. Previews and board covers

```
item.update {"itemId":"pricing-a","patch":{"preview":{"resource":{"rootId":"renders","path":"pricing/pricing-a.png"}}}}
```

`"preview":null` clears it. A board's Home cover is its owner item's preview
(else a collage of its first tiles): preview the `ownerItemId` from `board.get`,
never `board.json`. Show the real work, cropped to what sets it apart; unbuilt
work gets no preview. At 25% zoom every tile should be distinguishable.

## 10. Versions and other boards

For a new HTML version save `name-v02.html` beside `name-v01.html`; the item picks
it up, so share the same link. To show an item on another board, `placement.reference
{"sourceBoardId":"A","placementIds":["P"],"targetBoardId":"B"}` shares its review;
`item.duplicate` makes an independent copy.

## 11. Pictures for the conversation

```sh
node tinka/app/cli.mjs item shot ITEM_OR_PLACEMENT_ID --config tinka/local/config.json --out /abs/shot.png --width 390
node tinka/app/cli.mjs board overview BOARD_ID --config tinka/local/config.json --out /abs/board-r01.png
```

Both need Tinka running and a Chrome-family browser; neither overwrites a file.
Both print the link to give first, then the picture to show with it.

## 12. Comments

```sh
node tinka/app/cli.mjs inbox --config tinka/local/config.json
```

Check it when comments come up and before finishing. With
`A` = `{"id":"agent","label":"Agent","kind":"agent"}`, for each thread:

1. `feedback.setStatus {"threadId":"T","actor":A,"status":"working"}`
2. `feedback.list {"threadId":"T","includeBodies":true}`; `itemId`, `targetLabel`
   and any `refs` name the target.
3. Change the work, then `feedback.reply {"threadId":"T","author":A,"body":"What changed.","changes":[{"kind":"item","id":"pricing-a","boardId":"B","label":"Pricing A"}],"status":"addressed"}` (or `"question"`).
4. Never resolve or reopen a person's comment.

## 13. Mistakes the server will not catch

- A board nobody can read at Fit: more than about 100 words, text under 40, or a
  sticky for each remark.
- `item.create` without `boardId` puts the item on no board.
- A misspelled path, temp file or missing root folder is accepted, then breaks.
- Pointing an existing root ID at another folder moves every item under it.
- Overwriting an HTML file instead of saving `-vNN`, a new item per version, or
  `duplicate` instead of `reference` loses rounds or splits review history.
- Recreating or renaming IDs detaches comments.
- Hand edits to `.tinka/`, legacy `board.json`/`rounds.json` or thread files
  bypass locking or are ignored.
- `item.update` replaces whole `build`, `review` and `content` objects; use
  `item.review` for note and star.
- Unfinished work left `ready`, invented previews, private paths in previews.
- Text between `tinka:start` and `tinka:end` markers is replaced on update.
- Links built from an old URL or port may open another project.
- After editing a commented Markdown file, run `document.reanchor {"itemId"}`.

## Read the full docs first for

PROTOCOL: init, migration, recovery ("Initialize, migrate and recover"); move,
archive, remove, delete ("Organization and review"); guarded edits ("Guarded
common saves", "Guarded structural edits (baseline version 2)"); paste and
guarded import ("Deferred cut and paste", "Clipboard images and dropped files");
anchors and highlights ("Relative point and document anchors", "Persistent text
highlights and editing controls"); legacy boards ("Legacy boards" to "Remove an
item"); HTTP ("HTTP and concurrent agents"). AGENT: show on parent ("Make the
work visible"); pinned comments ("Working your comment inbox"); containers,
groups, stacking ("Basic vs. advanced Tinka tools"); install and updates
("Install and upgrade"); old history in TINKA.md ("Moving old history out of
TINKA.md").
