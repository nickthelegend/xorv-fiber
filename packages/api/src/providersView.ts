import { PRICES, PROVIDER_IDS, type ProviderId } from "./config.js";
import { PROVIDER_INFO } from "./agents/providers.js";
import { catalog } from "./flows/buy.js";
import { providerInbound } from "./channels.js";
import { money } from "./fiber/amount.js";
import { identity } from "./nodes.js";

const SERVICE_TEXT = {
  extract: "URL → title, summary, 3–8 facts each with an exact quote from the page, links",
  watch: "Re-reads a URL every N seconds; pays per update (one invoice per update, or keysend)",
  translate: "Text → translation + an independent back-translation so the meaning can be checked",
};

export async function listProviders() {
  return Promise.all(
    PROVIDER_IDS.map(async (p: ProviderId) => {
      let inbound: number | null = null;
      let online = true;
      try {
        inbound = money(await providerInbound(p)).ckb;
      } catch {
        online = false;
      }
      const services =
        p === "scout"
          ? [
              { id: "extract", kind: "job", priceCkb: PRICES.scout.extract, unit: "job", description: SERVICE_TEXT.extract },
              { id: "watch", kind: "subscription", priceCkb: PRICES.scout.watch, unit: "update", description: SERVICE_TEXT.watch },
            ]
          : p === "hazy"
            ? [{ id: "extract", kind: "job", priceCkb: PRICES.hazy.extract, unit: "job", description: SERVICE_TEXT.extract }]
            : [{ id: "translate", kind: "job", priceCkb: PRICES.lexi.translate, unit: "job", description: SERVICE_TEXT.translate }];
      let pubkey: string | null = null;
      try {
        pubkey = identity(p).pubkey;
      } catch {
        online = false;
      }
      return {
        id: p,
        name: PROVIDER_INFO[p].name,
        tagline: PROVIDER_INFO[p].tagline,
        pubkey,
        online,
        inboundCkb: inbound,
        disclosure: PROVIDER_INFO[p].disclosure,
        services,
        catalog: catalog(p),
      };
    }),
  );
}
