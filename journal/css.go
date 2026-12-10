package main

// journalCSS styles the journal's own pieces: the daily page, the pickers,
// the calendar and the statistics. Colours, type and radii come from the
// shared tokens in internal/web, so light and dark mode both work.
const journalCSS = `
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.barform { margin: 0; }
.sidefoot { padding: 0 10px; }
.datenav { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.datename { font-weight: 600; font-size: 15px; padding: 0 6px; }
.jump { display: flex; gap: 6px; align-items: center; margin: 0; }
.jump input[type=date] { width: auto; padding: 6px 10px; }
.jump button { padding: 6px 12px; }
.inlinesel { display: flex; gap: 10px; align-items: center; margin: 0; font-size: 14px; font-weight: 500; flex-wrap: wrap; }
.inlinesel select { width: auto; padding: 6px 10px; }
.lbl { display: block; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); font-weight: 600; margin: 0 0 8px; }
.blk { margin: 14px 0; }
.blkhead { display: flex; flex-direction: column; gap: 2px; margin-bottom: 10px; }
.blkhead .lbl { margin: 0; }
.blk > input, .blk > textarea { margin-top: 2px; }
.blk > input + input, .blk > label + input { margin-top: 8px; }
.prompt { margin: 12px 0 4px; font-weight: 600; font-size: 14px; }
.pickrow { display: flex; flex-wrap: wrap; gap: 8px; }
.pick { position: relative; display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 14px; font-weight: 500; cursor: pointer; }
.pick input { position: absolute; opacity: 0; width: 1px; height: 1px; margin: 0; }
.pick > span { display: inline-flex; align-items: center; gap: 6px; padding: 7px 14px; border-radius: 999px; background: var(--fill); color: var(--text); }
.pick input:checked + span { background: var(--tint); color: var(--accent); }
.pick input:focus-visible + span { outline: 3px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 2px; }
.pick.big > span { padding: 9px 16px; font-size: 15px; }
.blockpick { display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; margin: 0; font-size: 14px; font-weight: 500; cursor: pointer; }
.blockpick input[type=checkbox] { width: auto; margin: 0; flex: none; }
.blockpick .muted { margin-left: 6px; }
.emo { font-size: 1.2em; line-height: 1; }
.inlinefield { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.inlinefield input { width: 120px; }
.scalefield { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin: 10px 0 0; font-weight: 500; font-size: 14px; }
.scalefield > span { flex: 1; min-width: 0; }
.scalefield input { width: 100px; margin: 0; }
.photos { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; margin-bottom: 12px; }
.photo { margin: 0; min-width: 0; }
.photo img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: var(--radius-sm); background: var(--fill); display: block; }
.photo figcaption { display: flex; justify-content: space-between; align-items: center; gap: 6px; font-size: 13px; margin-top: 6px; color: var(--muted); }
.photo figcaption span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.uploadrow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.uploadrow input[type=file] { width: auto; max-width: 100%; }
.uploadrow input[name=caption] { width: 220px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chips a.tag { color: var(--accent); }
.blockrow { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; border-top: 1px solid var(--separator); }
.blockrow:first-of-type { border-top: 0; }
.moves { display: inline-flex; gap: 6px; flex: none; align-items: center; }
.itemrow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 0; border-top: 1px solid var(--separator); }
.itemrow:first-of-type { border-top: 0; }
.itemrow input { width: auto; flex: 1 1 180px; min-width: 0; }
.itemrow input.emojiin { flex: 0 0 72px; text-align: center; }
.itemrow input.smallnum, .addrow input.smallnum { flex: 0 0 96px; }
.itemrow select { width: auto; }
.itemrow .moves { margin-left: auto; }
.addrow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--separator); }
.addrow input { width: auto; flex: 1 1 180px; min-width: 0; }
.addrow input[name^=emoji] { flex: 0 0 72px; text-align: center; }
.addrow select { width: auto; }
.newlayout select { width: auto; }
.rowcard { display: block; color: var(--text); margin: 12px 0; }
.rowcard:hover { text-decoration: none; box-shadow: inset 0 0 0 1px var(--accent), var(--shadow); }
.rowdate { display: block; font-size: 13px; color: var(--muted); }
.rowcard strong { display: block; margin: 4px 0 2px; font-size: 16px; font-weight: 600; }
.excerpt { margin: 4px 0 8px; }
.searchform { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 0; }
.searchform input[type=search] { width: 240px; max-width: 60vw; padding: 5px 12px; }
.searchform select { width: auto; padding: 5px 10px; }
.searchform label.inline { margin: 0; }
.weekhead, .cal { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; }
.weekhead { font-size: 12px; color: var(--muted); font-weight: 600; text-align: center; margin-bottom: 6px; }
.cell { min-height: 96px; border-radius: var(--radius-sm); background: var(--surface); padding: 8px; display: flex; flex-direction: column; gap: 4px; color: var(--text); box-shadow: var(--shadow); min-width: 0; }
.cell.pad { background: none; box-shadow: none; }
.cell .dnum { font-size: 13px; font-weight: 600; }
.cell.today { box-shadow: inset 0 0 0 2px var(--accent); }
.cell.s1 { background: color-mix(in srgb, var(--bad) 16%, var(--surface)); }
.cell.s2 { background: color-mix(in srgb, var(--warn) 12%, var(--surface)); }
.cell.s3 { background: var(--surface-2); }
.cell.s4 { background: color-mix(in srgb, var(--good) 18%, var(--surface)); }
.cell.s5 { background: color-mix(in srgb, var(--good) 34%, var(--surface)); }
.cell:hover { text-decoration: none; box-shadow: inset 0 0 0 1px var(--accent); }
.statgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 12px; margin: 16px 0; }
.stat { background: var(--surface); border-radius: var(--radius); padding: 16px 18px; box-shadow: var(--shadow); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.stat strong { font-size: 26px; font-family: var(--display); font-stretch: 110%; }
.stat .lbl { margin: 0 0 4px; }
.bars { display: flex; flex-direction: column; gap: 10px; }
.barrow { display: grid; grid-template-columns: 200px 1fr 110px; gap: 12px; align-items: center; font-size: 14px; }
.bar { height: 8px; border-radius: 999px; background: var(--fill); overflow: hidden; display: block; }
.bar i { display: block; height: 100%; background: var(--accent); border-radius: 999px; }
.gate-foot { margin-top: 16px; text-align: center; }
p + .lbl, .actions + .lbl { margin-top: 20px; }
.forgot { margin-top: 18px; }
.forgot summary { cursor: pointer; color: var(--accent); }
.tabs { margin-top: 0; }
@media (max-width: 800px) {
  .barrow { grid-template-columns: 1fr; gap: 4px; }
  .weekhead, .cal { gap: 4px; }
  .cell { min-height: 68px; padding: 6px; }
  .blockrow { flex-wrap: wrap; }
}
`
