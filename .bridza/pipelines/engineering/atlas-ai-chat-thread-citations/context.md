# Atlas AI chat thread with two-way citations

## What
Turn the one-shot Ask panel into a **conversation** about the codebase, wired
both ways to the diagrams.

- Multi-turn thread: follow-up questions carry the prior turns plus the context
  packs already sent, within a stated token/byte budget; when the budget forces
  a drop, the UI says which turns were summarised or dropped.
- Threads persist per repo under `.bridza/atlas/threads/*.json` (written via
  the existing store/fs helpers), survive a reload and an app restart, and can
  be renamed, deleted and switched between from a thread list.
- Selection pinning: a turn records which node it was asked about. Changing the
  diagram selection mid-thread adds a new pinned context rather than silently
  changing the subject, and the pinned chips are removable.
- **Two-way citations**: `file:line` references in answers are clickable and
  (a) open the file and (b) select and reveal that node in the active lens —
  scrolling/zooming it into view. Conversely, selecting a node filters the
  thread to turns that touched it.
- Copy/export a thread as markdown.

## Why
Understanding a system is a conversation, not a lookup: the second question is
always "…and how does that reach the server?" A one-shot ask throws that away
and makes the user re-establish the subject every time. Persisting threads also
turns accumulated answers into a repo artefact the next person (or agent) can
read, and the citation round-trip is what keeps the chat and the diagram from
becoming two disconnected tools sharing a screen.

## Acceptance criteria
- A follow-up question is answered with the prior turns in context: asking
  "what calls it?" after "what is this file?" resolves "it" to the pinned node,
  with no restatement by the user.
- Threads are persisted per repo, listed newest-first, and restored after a full
  app restart with their turns, pinned selections and agent/model choices
  intact; renaming and deleting a thread updates the list and the files.
- Budgeting is explicit: when history plus context exceeds the budget, the
  oldest turns are dropped or summarised and the UI states what happened; it
  never silently truncates mid-message.
- Changing the diagram selection while a thread is open adds a second pinned
  context chip; the next question includes both, and removing a chip removes it
  from subsequent turns.
- Clicking a `file:line` citation opens the file and selects + reveals the
  matching node in the active lens; when no node matches (e.g. the file is
  filtered out of the current view), the UI says so instead of doing nothing.
- Selecting a node offers "show turns about this" and filters the thread to
  those turns, with a clear control to unfilter.
- Export copies the thread as markdown including questions, answers and
  citations.
- Streaming, stop and process hygiene from `atlas-ask-ai-about-selection` still
  hold across a multi-turn thread: stopping turn 3 leaves turns 1–2 intact and
  no orphaned child process.
- Unit tests cover thread persistence (write → reload → restore), budget
  trimming, pinned-context accumulation and citation→node resolution (match and
  no-match), with an injected fake runner; no real agent spawn.
