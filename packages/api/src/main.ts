import { AGENT_IDS } from "./config.js";
import { loadIdentity } from "./nodes.js";
import { auth } from "./auth/biscuit.js";
import { initBudget, setBeforeRevoke } from "./flows/budget.js";
import { cancelAllHeld, startJobReaper } from "./flows/jobs.js";
import { startCreditsWatch } from "./flows/credits.js";
import { stopAllSubscriptions } from "./flows/subscriptions.js";
import { seedCatalog } from "./flows/buy.js";
import { startServer } from "./server.js";
import { warmSnapshots } from "./state.js";
import { ownerAddress } from "./owner.js";

async function main(): Promise<void> {
  console.log(`biscuit auth on Ava's node: ${auth.enabled ? "on" : "off"}`);
  for (const id of AGENT_IDS) {
    try {
      const i = await loadIdentity(id);
      console.log(`${id}: ${i.nodeName} ${i.pubkey.slice(0, 12)}… ${i.address}`);
    } catch (e) {
      console.error(`${id}: node not reachable yet (${(e as Error).message})`);
    }
  }
  console.log(`owner: ${await ownerAddress().catch((e) => `unavailable (${(e as Error).message})`)}`);
  setBeforeRevoke(async () => {
    // only what Maya's budget pays for: Kai's jobs and the watches Ben pays for keep running on his own credits
    await stopAllSubscriptions("ava");
    await cancelAllHeld("owner revoked the budget", "ava");
  });
  // Anything still held from a previous run goes back to Ava.
  const n = await cancelAllHeld("server restarted before a decision").catch(() => 0);
  if (n) console.log(`cancelled ${n} held job(s) left from the last run`);
  await stopAllSubscriptions();
  await initBudget().catch((e) => console.error("budget init:", (e as Error).message));
  startJobReaper();
  startCreditsWatch();
  startServer();
  warmSnapshots();
  void seedCatalog();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
