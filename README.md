# Production Bureau

A React/Vinext app for read-only WarEra employee production optimization. It reads the game's data and suggests a plan; all game changes remain manual. An unofficial fan tool, not affiliated with WarEra.

## Start

Needs Node 22.13 or newer.

```bash
npm install
npm run dev -- --host 127.0.0.1 --port 8777
```

Then open http://127.0.0.1:8777/. On a Mac, after `npm install`, you can also double-click `Start Production Bureau.command`.

## Use

Search a saved player by name or ID. The included census covers 124 active US citizens, 812 companies and 1,032 employees observed 28 October 2026. Each result displays its observation time. Use **Connect live API** with a WarEra API token for fresh name search and a complete company/employee import. Tokens stay in browser memory, transit only through a fixed-host read-only server proxy and are never stored.

Select a player and click **Optimize** to get one ordered checklist. The default seven-day search compares keeping everyone, changing headcount and assigning a Talks to Machines employee to run a company alone. It screens individual dismissals and pairs, then tests whether dismissing another person from a leading team adds profit after fees and training value. It includes production changes, wages, employee transfers, available tools and one-time costs. Settings let you change the horizon, protect individual employees, lock companies or adjust prices and engine levels. You can copy or export the winning plan.

**Reassign employees** includes free transfers between your own companies and direct swaps between full companies. No separate capacity override or spare slot is needed, and transfers add no general happiness penalty. Trait-specific effects still apply: Creature of Habit can reduce production after a transfer, and Veteran depends on time in the same company. Current API rosters add +3 happiness per responsibility point; historical rosters retain their original responsibility mitigation. Loyal still halves applicable happiness losses. Final company capacities, locks and retention protection still apply.

## Model

The engine compares ingredient-adjusted product value, NPC payroll, manager wages and automated engines. It rebuilds verified trait, tool, nationality and coworker effects, applies company relocation fees and free-move credits, and integrates known dated effects. Self-work is quoted separately. Employee moves and direct pair swaps are ordered to respect capacities and reach the proposed teams. Complete any linked swap sequence in order to reach the final teams. Dismissal candidates are ranked on cash after setup costs and the estimated training value lost. A dismissal is recommended only when the winning candidate improves on keeping everyone over the selected horizon and can be executed at the snapshot time.

This is a deterministic multi-start local search, not a guarantee of global optimality. Unknown contextual traits and baseline mismatches conservatively lock companies. Each working tool can be reassigned to any employee in any industry. The optimizer matches individual hammers to employees using expected gold over the selected horizon, accounting for the rolled bonus, condition, away time, Handy and Improviser. Hegav’s saved roster includes the 56 spare hammers in the December 3 inventory screenshot. In **Tools & equipment**, you can add missing copies in bulk or edit an individual hammer’s condition. Edits are saved by player on this device when you optimize. The workforce view shows the current and planned production effects of named Nemesis relationships (−15%) and Band of Brothers (+15% per male coworker, up to +30%). Specialization growth is projected separately for each good up to its 20% cap. Inventory conversion, skill resets, replacement hiring, new equipment purchases, manual training, market liquidity and national government selection are not optimized. See `src/mechanics-notes.md`.

## Develop

Run `npm run dev -- --host 127.0.0.1 --port 8777`. Run `node --test tests/*.test.mjs` for model/API audits. The Sites build helper packages the React frontend, Web Worker and read-only API route. Existing starter hosting/auth integration is preserved.

No game login, account creation or mutation endpoint is used.
