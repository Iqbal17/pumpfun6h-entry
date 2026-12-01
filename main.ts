// Dev-skin sniper for the Six-Hour Pump.fun Paper Trading Sprint
// (agent-fun/replay/v2). The strategy lives in strategy.ts — including the
// decision record that weighs hold-cash, equal-weight, momentum, reversion
// and the unfiltered sniper against the chosen creator-commitment filter —
// and the SDK shim is vendored at vendor/makefun-bot.ts. The grader runs
// `node /bot/main.ts`; Node 22 runs this TypeScript as-is, no build step.

import { runBot } from './vendor/makefun-bot.ts';
import { createBot, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createBot(DEFAULT_PARAMS));
