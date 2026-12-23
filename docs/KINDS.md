# Where does this go?

Still thinking it through together? Follow "Thinking together on a board" in the quick reference.

Otherwise ask one question: **when someone comes back for this, what will they be asking?**

| They will ask | It is | So |
|---|---|---|
| **Which one?** | a choice | Options side by side, the same size, each with a short name. One section for each round, newest on top. |
| **What is true now?** | a state | Change the thing that is there; never add a second. Columns if things move through steps, Poster for one or two big facts. |
| **What happened, or when?** | a log | One thing per date, newest first, in one column. Calendar if the dates are still to come. |
| **Where is that thing?** | a library | Grid. One section for each subject, named with the word they would look for. |
| **How does it fit together?** | an explanation | Flow if order matters, Map if it does not. |
| Nothing: they are arranging it by hand | theirs | Free. Move nothing. |

**The kind arranges a section. The subject names it.** A board can hold several kinds; a section holds one.
**Proof** (screenshots, test pictures) is not a kind. It goes with the thing it proves, closed.
**Not sure?** Treat it as a library.

## Adding to a board: stop at the first yes
Several subjects at once? Sort by subject first, then do this for each.
1. **Would nobody come back for it?** Add nothing; say it in the chat. (If the person asked for it on the board, add it.)
2. **Is it there already, or an older one of it?** Make yours the new version, in the same place.
3. **Is it a new round of a choice,** three or more new options? New section above the last round. One or two more go beside the others.
4. **Does a section have this subject?** Join it and keep its way.
5. **Are there three or more things on one subject, or one thing with parts of its own** (a plan, a flow, a comparison)? New section, on top.
6. **Otherwise: Not sorted,** never the bottom of the board. It is an ordinary section, a Grid; if there is none, make it, on top. When a third thing on the subject comes, make their section.

Then give the person its Tinka link and its place.

## Rules of thumb
- **Show three, close the rest.** Thirty screenshots are three good ones and a closed board called "All pictures". Closed things are still inside.
- **A section is full at 12.** Before that, make it longer into empty space, moving nothing. After that, put new things on a board inside it (but a new round follows step 3).
- **A new piece of work gets a board of its own,** inside the board that has its subject. On Home only if no board has it.
- **Words a person may have written** change only when they asked for that change. Otherwise leave them, and say what is out of date.
- **An area** is a tint behind things on a Free board, never a text box.
- **Finished?** An answered question leaves the waiting ones for a closed section, "Done", with its answer. A choice that is made: decision first, winner marked, round closed. Delete nothing.
- **Keep open** the newest section and anything waiting for an answer. Never close what a person opened.
- **Names:** two to five words, subject first, date or round last: "Menu colors, round 3". Never only a day. Look for the name before you make it.
- **Move only what you know is yours.** If you cannot tell, leave it and say so. A person's layout is always theirs: put yours in one section, in clear space.

## These words in today's Tinka
Sections cannot close or arrange themselves yet.
- **Section:** `region.create`, with its name as `text`. To make it longer: `decoration.update` with a new `height`.
- **Closed:** on a board inside, `board.create` with `parentBoardId`. Do this only with what you are adding now; leave older rounds as they are. Show every option of a new round, however many.
- **Side by side, Grid, one column:** set `x`, `y`, `width` and `height` yourself. Or add your things first, then `container.create` lays them out in a row, a column or a grid (`children`: `{"placementId":"…"}`). It does not look for clear space, so leave room for the whole box.
- **Flow, Map:** shapes joined by arrows.
- **On top:** the clear space above the newest section; `y` may be negative. Never push things down.
- **"Done":** a board inside with that name. Use `placement.move` for a finished thing you know is yours. If it is not, put the answer in a note beside it.
- **A choice that is made:** the decision goes in a note above its round. The round stays.
- **Yours:** what you added in this job, or what you were told is yours. The board does not record who added a thing.
