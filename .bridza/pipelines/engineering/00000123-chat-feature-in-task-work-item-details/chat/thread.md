# Chat — Chat feature in task/work item details

One block per turn, oldest first. Each turn ran the task's agent in the task's
worktree and landed its own commit. The same text is in the `chat.turns`
records in metadata.json and in each turn's commit message.

## 2026-09-23T09:39:37.787Z · turn 1 · claude

**You:** what is this task about

**Agent:** This task adds a chat box to each task's detail page. Right now you can only change a finished task by re-running a whole stage or opening a terminal. With this, a round 💬 bubble sits in the bottom-right corner. You click it, type a plain request like "make the button blue" or "undo the last change", and the agent makes that change in the task's own copy of the code. While it works, the chat shows what it's doing step by step ("reading board.jsx", "running tests"), and each request gets saved as its own commit without touching the stages that are already done. The point is to let anyone make those last small fixes by just talking to the agent. I didn't change anything, I only read the spec. Separately, a few connected services (Figma, Google Calendar, Asana, Atlassian, Intercom, Linear, Notion, Slack) can't be used until you sign in to them in your claude.ai connector settings or with `/mcp`.

