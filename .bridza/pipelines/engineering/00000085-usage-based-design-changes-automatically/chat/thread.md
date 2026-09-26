# Chat — Usage based design changes automatically.

One block per turn, oldest first. Each turn ran the task's agent in the task's
worktree and landed its own commit. The same text is in the `chat.turns`
records in metadata.json and in each turn's commit message.

## 2026-09-26T07:48:20.843Z · turn 1 · claude

**You:** what did you change summarize in 20 words

**Agent:** I didn't change anything this turn. Earlier steps added a spec, acceptance checklist, design doc and clickable prototype: rarely used buttons move into a "More" menu.

## 2026-09-26T07:48:44.987Z · turn 2 · claude

**You:** i mean what was added to the specs

**Agent:** Nothing's been changed since the spec stage, so this is what that stage wrote. The spec says buttons you rarely click in the task-detail action bar move into a clearly labelled "More" menu on the same bar, one click away. The app decides which buttons to move by counting your own clicks, not from a fixed list. A button only moves after the bar has had 20 clicks in total, and only if it gets under 5% of the clicks and hasn't been used in 30 days. If you start using a button from "More" and it reaches 10% of clicks, it comes back to the bar. Some buttons can be marked as never moving, no more than half the buttons can be moved, and at least 3 always stay visible. Buttons don't move while you're using the bar; the new layout shows up the next time the bar opens. Click counts stay on your device and aren't sent anywhere. Settings gets a switch called "Adapt toolbars to my usage" and a "Reset learned usage" button. The acceptance list turns each of these rules into a check, plus tests, and says the board and navigation screens stay as they are.

