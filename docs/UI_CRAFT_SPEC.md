# VEIL CRAFT PASS — IMPLEMENTATION SPEC (v1, final)
Scope: execution layer only. Obsidian/brass/ivory palette, Cormorant/Hanken/JetBrains fonts, 2px cards + pill chips are FIXED. Files: `web/app.html`, `web/veil-ui.css`, `web/veil-app.js` (all paths relative to `C:/Users/USER/veil-shielded-wallet/`).

---

## 1. TOKENS — final `:root` block (add to top of veil-ui.css; palette values unchanged except `--faint` retint)

```css
:root {
  /* TYPE — text (11px absolute floor; uppercase micro-labels only, never lowercase prose) */
  --fs-micro: 11px; --fs-meta: 12px; --fs-body: 14px; --fs-title: 16px; --fs-h3: 19px; --fs-h2: 22px;
  /* TYPE — display (Cormorant only) */
  --fs-d3: 28px; --fs-d2: 40px; --fs-d1: 52px; --fs-hero: 80px;
  /* TRACKING — tracking is only ever applied to UPPERCASE */
  --track-tight: -.02em;  /* serif display */
  --track-ticker: .08em;  /* uppercase tickers in pills/chips */
  --track-caps: .18em;    /* uppercase micro-labels + buttons */
  --track-hero: .3em;     /* ceremonial ONLY: .eyebrow, .lock .kicker, .ov-title */
  /* SPACING (4/8 base) */
  --sp-1: 4px; --sp-2: 8px; --sp-3: 12px; --sp-4: 16px; --sp-5: 24px; --sp-6: 32px;
  /* RADIUS */
  --r-card: 2px; --r-sheet: 10px; --r-pill: 999px; /* --r stays = --r-card */
  /* LINE-HEIGHT */
  --lh-display: 1.05; --lh-body: 1.5; --lh-loose: 1.8;
  /* COLOR ROLES (contrast vs #0d0c0a) — ONE edit fixes AA app-wide */
  --faint: #8a8170;            /* RETINT in place: was #6a6354 (3.28:1, AA fail) → 5.08:1. Same warm sepia. */
  --text-disabled: #6a6354;    /* old --faint value — decorative marks, disabled chips, NEVER informational text */
  --tint-1: rgba(201,168,106,.04); --tint-2: rgba(201,168,106,.07); --tint-3: rgba(201,168,106,.10);
  --bg-page: #060504;
}
```

**Migration map** (apply mechanically across veil-ui.css + all inline styles in app.html + JS templates):
- **font-size**: 8/8.5/9/9.5/10/10.5 → `--fs-micro`; 11/11.5/12/12.5 → `--fs-meta`; 13/13.5/14/15 → `--fs-body`; 19 → `--fs-h3`; 22/23 → `--fs-h2`; 26/30 → `--fs-d3`; 38/40 → `--fs-d2`; 52 → `--fs-d1`; 76/86 → `--fs-hero`. Exceptions: nav labels 10px/.06em (six tabs must fit 424px); `.brdep code` (deposit address, load-bearing) → 12px mono.
- **tracking**: .01/.02/.04em on lowercase → **0** (delete); .08em → `--track-ticker`; .1–.26em → `--track-caps`; .3/.36/.4em → `--track-hero` (`.eyebrow`, `.lock .kicker`, `.ov-title` ONLY; `.section-h` drops to `--track-caps`).
- **spacing** (inline `margin-top` in app.html, 84 hits): -2px → delete; 6/8 → `--sp-2`; 10/12/14 → `--sp-3`; 16/18 → `--sp-4`; 24/26/28 → `--sp-5`; 34 → `--sp-6`; the `height:26px` spacer div (app.html:399) → delete, use margin.
- **radius**: 3px (`.xchip i`, css:231) → `--r-card`; 10px (`.picker-card`, css:257) → `--r-sheet`.
- **line-height**: 1.4–1.65 → `--lh-body`; 1.7–2.1 → `--lh-loose`; keep .92 only on `.bal-amount`.
- **color**: `--faint` retint is automatic. Move to `--text-disabled`: disabled chip text, hairline glyph decorations, `.cp` icons. Brass alphas: .035/.05 → `--tint-1`; .06/.07 → `--tint-2`; .10 → `--tint-3`; `#060504` → `--bg-page`.

---

## 2. GLOBAL CSS CHANGES — selector-by-selector (veil-ui.css unless noted)

| Selector (line) | Before → After |
|---|---|
| `.nav button` (:144) | `font-size:8.5px; letter-spacing:.1em` → `font-size:10px; letter-spacing:.06em` |
| `.btn:disabled` (:129) | `opacity:.4` only → add `pointer-events:none` (kills the ::after shine-sweep on disabled; sweep otherwise stays — it's earned on primary CTAs only). Add `.btn.ghost:disabled, .xchip:disabled, .assetpill:disabled, .sp-max:disabled { opacity:.4; pointer-events:none; }` |
| NEW `.btn.sm` | `{ width:auto; padding:8px 14px; font-size:10px; letter-spacing:.14em; }` — the ONLY button allowed inside cards |
| `.toast` (:176) | drop `white-space:nowrap`, `text-transform:uppercase`, `.18em` → `{ max-width:calc(100% - 48px); white-space:normal; text-align:center; text-transform:none; letter-spacing:.02em; font-size:var(--fs-meta); line-height:var(--lh-body); font-family:var(--sans); font-weight:500; }` + `.toast.tag { text-transform:uppercase; letter-spacing:var(--track-caps); font-size:var(--fs-micro); }` for ≤3-word confirmations ('Copied') |
| NEW focus | `:where(button,[role=button],input,textarea,[tabindex]):focus-visible { outline:1px solid var(--brass); outline-offset:3px; border-radius:var(--r); }` · `.btn:focus-visible { outline-color:var(--brass-lite); outline-offset:2px; }` · `.xchip:focus-visible,.assetpill:focus-visible,.sp-max:focus-visible,.assetsw button:focus-visible { outline-offset:2px; border-radius:var(--r-pill); }` · `.input:focus-visible,.sp-amt:focus-visible,.acct-name:focus-visible { outline:none; }` |
| NEW tabular nums | `.sp-amt,.sp-bal,.bal-amount,.amount-input,.item .amt,.papy,.drow .dv,.pu,.gbal,.acct-bal b,.ov-line .v { font-variant-numeric: tabular-nums lining-nums; }` (then delete opt-in `.num` usage over time) |
| NEW hit areas | `.iconbtn,.sp-max,.picker-x,.xchip,.backlink,.assetsw button { position:relative; }` + same list `::before { content:''; position:absolute; inset:-8px; }` · `.picker-x` padding 4→10px |
| `.wstep` (:114) | `font-size:9px; color:var(--faint)` → `font-size:11px`; `.wstep.pend` (:119) `opacity:.5` → `opacity:1; color:var(--text-disabled)` (never stack opacity on muted text) |
| `.rise` stagger (:70) | add `.active .rise:nth-child(n+6) { animation-delay:.42s; }` + `.norise .rise { animation:none; opacity:1; transform:none; }` (JS: in `go()`, `if (s.dataset.risen) s.classList.add('norise'); else s.dataset.risen = 1;`) |
| NEW reduced motion | `@media (prefers-reduced-motion: reduce) { *,*::before,*::after { animation-duration:.01ms !important; animation-iteration-count:1 !important; transition-duration:.15s !important; } }` |
| NEW `.skel` | `{ height:52px; margin-top:8px; border:1px solid var(--hair); border-radius:var(--r); position:relative; overflow:hidden; } .skel::after { content:''; position:absolute; inset:0; background:linear-gradient(90deg,transparent,var(--tint-2),transparent); animation:skel 1.3s var(--ease) infinite; } @keyframes skel { from{transform:translateX(-100%)} to{transform:translateX(100%)} }` |
| `.empty` (:110) | extend: `.empty b { display:block; font-family:var(--serif); font-weight:400; font-size:var(--fs-title); color:var(--dim); } .empty small { display:block; margin-top:6px; font-size:var(--fs-meta); color:var(--faint); }` |
| NEW `.errow` | `{ border:1px solid rgba(194,96,63,.35); border-left:2px solid var(--bad); border-radius:var(--r); padding:12px 14px; margin-top:10px; } .errow b { font-size:13px; font-weight:500; } .errow small { display:block; margin-top:5px; font-family:var(--mono); font-size:var(--fs-micro); line-height:1.7; color:var(--dim); word-break:break-word; } .erracts { display:flex; gap:8px; margin-top:10px; }` (buttons = `.btn.sm.ghost`) |
| NEW `.label` / `.note` | `.label { font:600 var(--fs-micro)/1 var(--sans); letter-spacing:var(--track-caps); text-transform:uppercase; color:var(--faint); } .label--hero { color:var(--brass); letter-spacing:var(--track-hero); }` — point all 11 micro-label selectors (.eyebrow/.section-h/.field label/.sp-lbl/.drow .dk/.acct-bal .k/.acct-row small/.bearer small/.ov-line .k/.ov-title/.lock .kicker) at these two specs. `.note { font:400 var(--fs-meta)/var(--lh-body) var(--sans); letter-spacing:0; color:var(--faint); }` for all multi-line footnotes; `.fine` reserved for one-line mono stamps |
| NEW semantic text | `.t-warn,.t-hint { color:var(--brass); } .t-bad { color:var(--bad); }` — replace inline `style="color:var(--bad|--brass)"` at veil-app.js:358, 2282, 2287, 2527, 2569 |
| `.item` (:106) | stays `align-items:baseline` for display rows; rule: **an .item never contains a button** (cards move to `.ocard`, §3) |
| Overflow menu | see §3 (`.omenu*` block) |
| NEW nav pending dot | `.nav button.pending::after { content:''; width:5px; height:5px; border-radius:50%; background:var(--brass); animation:wpulse 1.15s var(--ease) infinite; }` — JS toggles on Swap/Earn/Borrow/Bridge tabs while any record is in an active state (BR_ACTIVE, lend/borrow poll sets); clear on done/failed/refunded |
| app.html:5 | remove `maximum-scale=1` from viewport meta |
| app.html:404 | `#toast` gets `role="status" aria-live="polite"`; overlay (app.html:387) gets `role="dialog" aria-modal="true"`; `#ovStatus` gets `role="status" aria-live="polite"` |

---

## 3. CARD SYSTEM — one canonical order card (replaces `class="item"` + unstyled `.swapacts` in ALL six templates: fwdCardHtml, xswapCardHtml, rsCardHtml, lendCardHtml, borrowCardHtml, bridgeCardHtml — veil-app.js:1297, 1301, 1311, 1769, 2300, 2535)

**Root cause being fixed:** `.swapacts` has ZERO css rules (6 emit sites, 0 css hits — verified); its children inherit full-width 17px `.btn`. Up to 6 equal-weight buttons/card, with 'Key' (raw secret reveal) adjacent to the primary.

**Builder (one function, all five order types):**
```js
function orderCard({ i, title, meta, status, tone, stepper = '', extra = '', primary, secondary, menu = [] }) {
  const btn = (a, g) => `<button class="btn sm${g ? ' ghost' : ''}" data-act="${a.act}" data-i="${i}">${a.label}</button>`;
  const om = menu.length ? `<div class="omenu"><button class="omenu-btn" data-omenu aria-haspopup="menu" aria-expanded="false" aria-label="More actions"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button><div class="omenu-pop" role="menu" hidden>${menu.map(a => `<button role="menuitem" class="omenu-it${a.danger ? ' danger' : ''}" data-act="${a.act}" data-i="${i}"${a.confirm ? ' data-confirm="1"' : ''}>${a.label}${a.hint ? `<small>${a.hint}</small>` : ''}</button>`).join('')}</div></div>` : '';
  return `<div class="ocard"><div class="ocard-top"><div class="ocard-m"><b>${title}</b><small class="mono">${meta}</small></div><span class="statusline ${tone}"><i></i>${status}</span>${om}</div>${stepper}${extra}${primary || secondary ? `<div class="ocard-acts">${secondary ? btn(secondary, 1) : ''}${primary ? btn(primary) : ''}</div>` : ''}</div>`;
}
```
**CSS (append):**
```css
.ocard { padding: 15px 0; border-bottom: 1px solid var(--hair); }
.ocard-top { display: flex; align-items: flex-start; gap: 10px; }
.ocard-m { flex: 1; min-width: 0; } .ocard-m b { font-size: var(--fs-body); font-weight: 500; }
.ocard-m small { display: block; font-size: var(--fs-micro); color: var(--faint); margin-top: 3px; letter-spacing: 0; }
.statusline { flex: none; display: inline-flex; align-items: center; gap: 6px; margin-top: 2px; font-family: var(--mono); font-size: var(--fs-micro); letter-spacing: .14em; text-transform: uppercase; color: var(--faint); }
.statusline i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.statusline.live { color: var(--brass-lite); } .statusline.live i { animation: wpulse 1.15s var(--ease) infinite; }
.statusline.ok { color: var(--brass-deep); } .statusline.bad { color: var(--bad); }
.ocard-acts { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.omenu { position: relative; flex: none; }
.omenu-btn { width: 26px; height: 26px; display: grid; place-items: center; background: none; border: 1px solid transparent; border-radius: 50%; color: var(--faint); cursor: pointer; }
.omenu-btn::before { content: ''; position: absolute; inset: -8px; }
.omenu-btn:hover, .omenu-btn[aria-expanded="true"] { color: var(--brass); border-color: var(--hair-2); }
.omenu-pop { position: absolute; right: 0; top: calc(100% + 6px); z-index: 40; min-width: 200px; padding: 4px; background: var(--obsidian-2); border: 1px solid var(--hair-2); border-radius: var(--r); box-shadow: 0 18px 50px -18px #000; }
.omenu-it { display: block; width: 100%; text-align: left; padding: 10px 12px; background: none; border: 0; border-radius: var(--r); color: var(--ivory); font: 600 var(--fs-meta)/1.4 var(--sans); cursor: pointer; }
.omenu-it:hover, .omenu-it:focus-visible { background: var(--tint-2); }
.omenu-it.danger { color: var(--bad); }
.omenu-it small { display: block; font-weight: 400; font-size: var(--fs-micro); color: var(--faint); margin-top: 2px; }
```
**Menu behavior (one delegated listener, survives re-renders):** document-level click — close all open `.omenu-pop` unless target is its `[data-omenu]`; toggle on button, sync `aria-expanded`; `data-confirm` items arm on first tap (small text → 'Tap again to confirm', 3s timeout, `stopImmediatePropagation`); document Escape closes all. Existing `data-act`/`data-i` dispatch keeps working — but rebind as **container-level delegation** on #swapList/#rsList/#lendList/#boList/#brList (not per-button onclick).

**Action grammar (max 1 primary + 1 secondary visible):**
- Primary (`.btn.sm` solid): the one state-advancing verb — **Withdraw / Repay / Finish / Close / Retry** (Retry only on failed).
- Secondary (`.btn.sm.ghost`): always **Check** (kills Refresh/Resume; borrow 'repaid' continuation at veil-app.js:2297 becomes primary **Continue**, never 'Check').
- Menu, fixed order: **Copy address** · **Force close** (hint 'Up to 10% slippage — stays private') · **Rescue** [danger, confirm, hint 'De-shields to your public wallet'] · **Backup key** [danger, confirm, hint 'Reveals the raw secret — full control of this wallet'] · **Dismiss**. 'Clear'/'Cancel' die; one removal verb: Dismiss.
- Status tones: `live` (in-flight), `ok` (earning/completed), `bad` (failed), default. One hoisted `STATE_LABELS` table feeds all five families + fwdCardHtml (currently mapless — raw enums 'unshielded'/'trustlined' leak); fallback is `'Working…'`, never the raw string. NI enums mapped (see §5).
- **No raw G-addresses anywhere on cards.** Delete `ephG` from every status line (veil-app.js:1297, 1300, 1311, 1769, 2300, 2535). One helper `const shortG = g => g.slice(0,4)+'…'+g.slice(-4)`, mono, role-prefixed, used ONLY in the menu ('Copy address') and an optional quiet third meta line `One-time wallet ····D239`. Receive-screen full addresses (app.html:298/306) stay but get head/tail brass highlight (first 6 + last 4 in `--brass`, middle `--faint`).
- Stepper: reuse `stepperHtml` (veil-app.js:1749) on bridge cards — OUT: Unshield → Bridge → Delivered; IN: Deposit → Bridging → Delivered; ETA inline on the active step ('~2 min'), derived from `niStatus` (survives refresh).

**Render discipline (kills tap-eating + pulse restarts):** every list renderer computes `html` first; `if (el._veilHtml === html) return; el._veilHtml = html; el.innerHTML = html;`. Poll ticks that change nothing touch nothing. Applies to renderSwaps (1275), renderLends (1745), renderBorrows, renderBridges, brPoll (2512), rsPoll (1265).

---

## 4. PER-SCREEN FIXES (P0 → P2, file + edit)

**Global/App shell**
- P0 app.html:5 — drop `maximum-scale=1`.
- P0 veil-app.js:24 — replace `fmt()`: group integer part `(a / SCALE).toLocaleString('en-US')`, keep 2dp, handle negatives. Add `fmtCompact(v)` (≥1e6 → '14.54M', ≥1e4 → '532.1K'). Delete `fmtAmt` (:897) and `f4`/`f` helpers (:1729, :2172) — one precision policy: amounts 2dp (4dp when <1), APR/APY/health 2dp, unit prices <$10 4dp (picker only), quote estimates ≤4 significant decimals, MAX fills round DOWN to 2dp, Max-borrow floors (`Math.floor(x*100)/100`).
- P0 veil-app.js:213 — delete the `'chain: N notes seen…'` debug toast; :214 sync error → `.errow` above the ledger list.
- P1 — pickers (#swapPicker/#rsPicker) move out of `#s-swap`/`#s-onramp` (app.html:183, 213) to direct children of `.app` (sibling of #overlay); add backdrop-tap close (`e.target === backdrop`), one document Escape handler closing both, focus-return to opener, focus search on open.
- P1 — Enter submits: one delegated keydown — `if (e.key==='Enter' && e.target.tagName==='INPUT') closest('.screen').querySelector('.btn:not(.ghost):not(:disabled)')?.click()`.
- P1 — input canon: `#restorePhrase` (app.html:48), `#sendTo` (:85), `#brRecipient` (:125), `#wTo` (:323), `#pubTo` (:333) get `autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"`; `#brSearch` (:118) same + `enterkeyhint="search"`.
- P1 — convert click-divs to `<button>`: `.action` ×4 (app.html:70-73), `.bearer` (:64), `.acct-row` ×2 (:351-352), `#bal` veil-reveal (:61, add `aria-pressed`), `#rsTargetBtn` (:196). CSS: add `background:none;border:0;font:inherit;text-align:left;color:inherit` to those classes.
- P2 — topbar iconbtns (app.html:29-30) add `aria-label`; hide them on lock screen with the same condition as #nav (veil-app.js:66).

**Home**
- P1 veil-app.js:290-291 — Home ledger = `rows.slice(0,4)` + section-h right slot becomes `<span data-go="activity">View all →</span>` (replaces static 'Private' at app.html:76); Ledger tab keeps full list.
- P1 veil-app.js:283 — `renderBalance`: group thousands; digit-count font step: whole length >9 → 44px, >6 → 62px, else `--fs-hero`; same guard on `#acctShielded`.
- P1 app.html:73 — 'Send public' gets a public micro-badge (`.xchip i` style, text 'public'); 'Cash out' stays the one name for unshield (see §5).
- P2 veil-app.js:287 — ledger rows: 'Received · private' / 'Spent · private', subtitle `note #12`; index only in `.seq`.

**Send**
- P0 veil-app.js:303-332 — inline validation replaces toasts: `.field-err` line (12px, `--bad`) under the field, input border-bottom flips `--bad`, field focused; validate veil1/G format on paste (parseAddr, :321) with brass check on parse. Toast stays for async outcomes only.
- P1 app.html:84-87 — add balance + MAX under amount: `balance <span id="sendBal">—</span> · MAX` (`.sp-sub` pattern); MAX = top-2-notes spendable − 0.3 fee (reuse setMaxLend logic :1708). Placeholder :85 `veil: address` → `veil1…`.
- P1 — pre-proof confirm sheet (shared, all money flows): `.picker-card` + `.drow` anatomy — 'You send 6.00 XLM · They receive 6.00 XLM · Fee 0.30 XLM · To veil1…x4f2', button **Confirm & seal** → then the proving overlay. Same sheet for Bridge out, Supply, Borrow (swap's 'Review private swap' becomes this real step).

**Swap / hub**
- P1 app.html:104-108 — DELETE the 'Bridge cross-chain' hub card (Bridge keeps its nav tab — flagship feature, one entry point); bridge backlink (app.html:115) deleted.
- P2 app.html:180 — 'Scan for lost burners' demotes to section-h right-slot text action 'Recover funds →' (same handler).
- P2 app.html:196 — `#rsTargetBtn` → two xchips 'Shield to XLM' / 'Shield to USDC' driving switchAsset.
- P1 veil-app.js:869/877 — replace `window.prompt/confirm` in Finish with a `.picker-card` sheet: title 'Withdraw {code}', field 'To Stellar address', hint 'Must already accept {code}. Leftover XLM is returned there too.', button 'Withdraw & close'.

**Earn / Borrow**
- P0 — `#ldLiq`/`#boLiq` (veil-app.js:1738/2175) and poolrows (:1719/:2133) → `fmtCompact` ('14.54M USDC'); detail rows grouped 2dp.
- P0 veil-app.js:1688/2121 — 'Could not read pools — retry' → `.errow` with live `data-retry` button wired to the loader.
- P1 — loading → 3× `.skel` rows (never 'Reading live pools…'); 'No positions yet.' → `.empty` with `<b>` + hint + CTA.
- P2 veil-app.js:2178 — health verdict out of the value string: `1.32 · Risky` via `.dv.warn`/`.dv.bad`; app.html:282 key → 'Health after borrow'; :275 'SAFE 50%' → '50% of max'.
- P2 app.html:225-231, 259-265 — collapse triple section-h stacks: one screen title, chips/list labels use `.sp-lbl`, ≥`--sp-4` between groups.

**Bridge**
- P0 veil-app.js:2549 — 'Could not load — retry' → `.errow` + Retry → `initBridgeScreen()`; loading → 3× `.skel`.
- P0 — `#brAssets { max-height:272px; overflow-y:auto; }` AND collapse to selected-row + 'Change' chip once picked, so amount → recipient → CTA sit above the fold.
- P1 veil-app.js:2522/2526/2535/2569 — `CHAIN_NAMES` map (sol:'Solana', eth:'Ethereum', base:'Base', arb:'Arbitrum', bsc:'BNB Chain', pol:'Polygon', op:'Optimism', ton:'TON', near:'NEAR', btc:'Bitcoin', sui:'Sui', zec:'Zcash'; fallback capitalize). Card title 'SOL on Solana → shielded USDC'; deposit line 'Send exactly 0.061 SOL on Solana to:'; burner gone from status (§3).
- P1 — bridge cards get `stepperHtml` (§3); 'COPY ADDRESS' demotes to the mono address line + inline `.cp` icon (never a stacked `.btn`).
- P2 app.html:121-124 — add `.sp-sub` + MAX (= spendable − unshield fee, triggers quote); :128 + veil-app.js:2583 ETA → 'Usually under 5 min' / live `t<90 ? '~1 min' : '~'+Math.round(t/60)+' min'`; :132 disclaimer gets an id, swapped per mode in `bridgeApplyMode` (IN variant, and `#brBal` = '' in IN mode); hardcoded '34 chains' (app.html:106/119) → computed `new Set(_niTokens.map(t=>t.blockchain)).size + ' chains'`; :118 placeholder → 'Search asset or chain'.

**Receive / Onramp**
- P1 app.html:294-317 — hero = shielded QR + copy only; 'Your Stellar deposit address' + 'Shield your own funds' collapse into one 'Add funds' disclosure; 'Enable USDC deposits' (:311) moves inside #onramp card with caption 'Free — lets this address receive USDC'.
- P2 — extract `.qr`/`.addr-full`/`.secret` classes for the duplicated inline-styled blocks (app.html:297/305, 298/306, 356/363); gStatus branches → sentence case, one sentence each (§5).

**Account**
- P0 app.html:347 — hardcoded ' XLM' suffix on Shielded balance → `<span class="js-asset">XLM</span>` (USDC vault currently shows USDC amounts labeled XLM).
- P1 app.html:355/362 — secret reveals: render revealed phrase/key wrapped in the `.veil` blur requiring a second tap to unblur; reveal button becomes press-and-hold ~700ms with brass ring fill. The blur-veil is the brand's friction motif.
- P2 :354/:361 — paragraphs → `.note` class, drop inline overrides; 'use Cash out' copy aligned (§5).

**Overlay (all 9 flows)**
- P0 app.html:390-397 — give ids `#ovToK`, `#ovAmtK`, `#ovDoneH`; per-flow map: send 'Pay to the bearer'/'Sum of'/'Sealed & sent' · shield 'To'/'Amount'/'Shielded' · withdraw → 'Withdrawn' · swap 'Receive'/'You pay'/'Swap complete' · supply 'Pool'/'Amount'/'Position opened' · borrow 'Borrow'/'Collateral'/'Loan opened' · bridge 'To'/'Amount'/'Bridge started'.
- P1 — ALL terminal successes route through the crest-stamp done-overlay (bridge delivered, supply earning, borrow landed, rescue complete — currently a toast at veil-app.js:1798). The crest is Veil's confetti; spend it consistently. Error path: `#ovWork` renders `.errow` + Close button, kill the `sleep(2400)` auto-hide; focus `#ovClose` on done.

---

## 5. COPY TABLE — worst offenders (old → new) + state patterns

**Vocabulary law:** one term per concept — *one-time wallet* (never burner/swap wallet/position wallet/bridge wallet/receive wallet), *Cash out* (entry + title; CTA 'Withdraw to Stellar' allowed as the button verb), *Check* (poll), *Dismiss* (remove), *Backup key* (was 'Key'), *Force close* (was 'Force'). Sentence case authored everywhere; UPPERCASE only via CSS. Glyphs: ✓ terminal success (suffix, one space) · ●○ stepper only · ⚠ only caution mark · ✗/✕ deleted app-wide. No abbreviations ('addr', 'HF', 'tx' banned).

| Old (site) | New |
|---|---|
| 'chain: 37 notes seen, 0 yours…' (js:213) | *(delete — console only)* |
| 'No notes yet. Shield XLM to fund…' (js:289) | 'Nothing here yet' / 'Shield {A().label} to start your private balance.' |
| 'relayer not reachable — start it…' (js:358) | 'Proof sealed on your device ✓ — private sending is temporarily unavailable. Try again shortly; your funds are untouched.' |
| 'insufficient — need 12.30 XLM (amount + 0.30 relayer fee); max send 11.70' (js:332) | 'Not enough for this send. Max right now: 11.70 XLM (includes the 0.30 XLM fee).' |
| 'Not enough — need 7.00 (swap + ~2 envelope) in ≤2 notes; max 5.00' (js:719/750/1554/1951/2368) | 'Not enough for this swap. Max right now: 5.00 XLM.' (≤2-notes cap encoded in the number) |
| 'bootstrap failed — {JSON}' (js:782 et al.) | 'Couldn't set up the one-time wallet — {translated Horizon code}.' (op_underfunded → 'Not enough XLM for fees'; tx_bad_seq → 'Network raced us — try again'; op_no_trust → 'Destination can't receive {asset} yet'; raw JSON only in errow Copy-details) |
| 'Burner secret copied — import to a wallet…' (js:848) | 'Backup key copied. Import it into any Stellar wallet to recover these funds.' |
| 'Scan for lost burners' (html:180) | 'Recover funds →' |
| raw states 'unshielded'/'trustlined'/'recovered' (js:1300) | 'Funding…' / 'Preparing…' / 'Recovered — tap Backup key' (fwdCardHtml joins STATE_LABELS) |
| 'bridging… · GCRX72…' (js:2535) | 'Bridging — usually under 2 min' |
| 'Status: PENDING_DEPOSIT / KNOWN_DEPOSIT_TX / PROCESSING / INCOMPLETE_DEPOSIT / EXPIRED' (js:2498) | 'Waiting for your deposit' / 'Deposit seen — bridging…' / 'Bridging…' / 'Partial deposit — will be refunded' / 'Expired — refund on its way' |
| 'selecting notes…' / 'sealing with a zero-knowledge proof…' / 'broadcasting via relayer…' (js:317/347/353) | 'Preparing your funds…' / 'Sealing the proof on your device…' / 'Sending…' |
| 'Reshielding 5.20 USDC…' / 'Repaid + reshielded ✓' | 'Returning 5.20 USDC to your shielded balance…' / 'Repaid — collateral back in your shielded balance ✓' |
| '~30s–few min' (html:128) / '~433s' | 'Usually under 5 min' / '~7 min' |
| '✕ over limit / ⚠ risky / ✓ safe' (js:2178) | 'Over limit' (.t-bad) / 'Risky' (.t-warn) / 'Safe' |
| 'Copy addr' (js:1309) / 'Close & reclaim' / 'SAFE 50%' | 'Copy address' / 'Close' / '50% of max' |
| 'search asset or chain (usdc, eth, base, sol…)' (html:118) | 'Search asset or chain' |
| 'single-use · recoverable' vs 'recoverable · single-use' (html:133/178/209) | 'single-use · recoverable' everywhere |
| 40-word `.fine` walls (html:132/251/287) | One line: 'Unlinkable, not confidential — amounts stay public.' + `<details class="fine"><summary>How this works</summary>` holding the full honest text as `.note` sentences (custody/AML for bridge; health-watch for borrow; slippage for cross-asset) |
| gStatus branches (js:2713-2717) | 'One free tap enables USDC deposits — no XLM needed.' / 'Send at least 1.5 XLM to this address to activate it.' / 'Ready — send USDC here, then tap Shield funds.' / 'Funded — about 1 XLM stays reserved by Stellar.' |

**State patterns (the only three allowed):**
- LOADING: skeleton rows (`.skel` ×3 matching `.poolrow` geometry, 1 bar for quote values) — never placeholder text.
- EMPTY: `<div class="empty"><b>No positions yet</b><small>Supply from your shielded balance to start earning.</small></div>` + optional CTA that navigates to the fix.
- ERROR: `.errow` — `<b>Couldn't load chains</b><small>{full untruncated message}</small>` + `[Try again]` `[Copy details]`. Toast = confirmations only, ≤42 chars.

---

## 6. BUILD ORDER — six passes, one engineer, dependency-ordered

**Pass 1 — Tokens + contrast + type floor** (veil-ui.css only): add `:root` block, retint `--faint` → #8a8170, add `--text-disabled`, migrate font-size/tracking/radius/line-height per map, nav 10px/.06em, `.wstep` 11px + pend recolor, tabular-nums bake-in, tint tokens.
*Done when: side-by-side screenshot shows identical aesthetic, no text below 10px anywhere, all labels legible (AA), digits don't wobble on quote refresh.*

**Pass 2 — Global components** (veil-ui.css + app.html attrs): `.btn.sm`, toast rewrite, `.skel`/`.empty`/`.errow`/`.label`/`.note`/`.t-*`, focus-visible set, hit-area pseudos, reduced-motion, stagger n+6 + `.norise`, viewport/ARIA/input-canon attributes, div→button conversions, Enter-submit handler, picker relocation + Escape/backdrop/focus-return.
*Done when: keyboard can drive every flow with visible brass focus rings; toast wraps; Escape closes pickers; revisiting a tab doesn't replay the stagger.*

**Pass 3 — Formatting + copy helpers** (veil-app.js): new `fmt`/`fmtCompact` (delete fmtAmt/f4), `shortG`, `CHAIN_NAMES`, `STATE_LABELS` (all 6 templates incl. fwdCardHtml + NI map), Horizon-code translator, replacement table §5 applied, ETA humanizer, MAX round-down, chain-count computed.
*Done when: Borrow screenshot shows '14.54M USDC' liquidity + '0.87 USDC' max borrow; no raw enum, JSON, slug, or 'burner' string anywhere on screen.*

**Pass 4 — Card system** (veil-app.js + css): `orderCard()` builder + `.ocard`/`.statusline`/`.omenu` CSS + delegated menu/action listeners; migrate all six templates; action grammar (1 primary + Check + ⋯ menu w/ danger confirms); ephG off status lines; stepper on bridge cards; diff-guard render + container delegation; nav pending dot.
*Done when: a loan card in 'failed' state shows ≤2 buttons + ⋯; bridge card shows a 3-step stepper and no G-address; poll tick causes zero visual blink; Rescue requires tap-again-to-confirm.*

**Pass 5 — Per-screen IA** (app.html + veil-app.js): errow retries on Bridge/Earn/Borrow loaders, skeletons, `#brAssets` clamp + collapse-on-select, hub bridge card deleted, Home ledger slice(0,4) + View all, balance auto-shrink, Account XLM-suffix fix, Send balance/MAX + inline validation, Receive consolidation, `#rsTargetBtn` → chips, disclaimer `<details>` compression, window.prompt → sheet, Earn/Borrow header collapse.
*Done when: on a 360px viewport, Bridge shows search → 6-row list → amount → CTA in one screen, failed loads show a working Retry, and Send blocks bad input inline without a toast.*

**Pass 6 — Ceremony** (veil-app.js + app.html): pre-proof confirm sheet (Send/Bridge/Supply/Borrow, 'Confirm & seal'), per-flow overlay label/heading map, all terminal successes through the crest-stamp done-overlay, overlay errow error path + focus management, press-and-hold + `.veil`-blur secret reveals.
*Done when: every money flow shows a you-send/you-receive sheet before proving, every completion ends on the stamped crest with a flow-specific title, and revealing a secret takes a hold + an unblur tap.*