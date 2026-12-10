# Release notes: 0.4

Fontaine 0.4 adds **sessions**, *persistent notes* and hot exit. This page is a
sample for screenshots of the Markdown views.

## What changed

- Sessions keep their own tabs, notes and folder
- Quitting never asks; unsaved work comes back
  - including files changed or deleted meanwhile
- Switch with `Ctrl+Alt+S`

## Checklist

- [x] Restart test passes
- [x] Smoke test passes
- [ ] Bench on a quiet machine

> Hot exit is on by default. A setting to turn it off is on the list.

## Timings

| Step | Budget | Measured |
|:--|--:|--:|
| Session switch | 100 ms | 20–40 ms |
| Restore at start | 250 ms | 1 tab loads |

```ts
export async function requestQuit() {
  await flushStashes();
  await persistNow();
  await quit();
}
```

See [the plan](PLAN.md) for what comes next.
