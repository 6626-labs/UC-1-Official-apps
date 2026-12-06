# To-do

To-do lists kept on the UC-1. Keep several lists, add tasks with one text
field and Enter, tick them off, give them a due date or a short note, move
them up or down, and filter by All, Active or Done. Overdue tasks are marked.
Plain HTML forms; a small optional script ticks tasks without reloading the
page. No network.

## Security model

- Lists live in one JSON file on the device (`todo.json` in the `lists`
  volume), rewritten atomically on every change so a power loss keeps either
  the old or the new version.
- State-changing requests are refused when the browser marks them as
  cross-site, so another site cannot change your lists.
- Requests are capped at 64 KB; tasks at 500 characters, notes at 2000, list
  names at 60, with at most 50 lists of 2000 tasks each.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `TODO_LISTEN` | `0.0.0.0:8080` | Listen address |
| `TODO_STATE` | `/data` | Directory of `todo.json` (the `lists` volume) |

## Limitations

- "Overdue" and "Due today" use the UC-1's clock in UTC, so they can be off
  by a few hours around midnight, or wrong if the device clock is not set.
- Tasks are reordered with move up and move down buttons; there is no drag
  and drop.
- Deleting a task or a list cannot be undone.
