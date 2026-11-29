import { anthropic } from "eve/models/anthropic";
import { defineAgent } from "eve";
import { openPurchaseMiddleware } from "@agent-cards/commerce-sdk";
import { wrapLanguageModel } from "ai";

export default defineAgent({
  // While a purchase is open with Agentcard, the model calls the buy tool first on every message of the shopper, so a
  // shopper who answers only part of what Agentcard asked still reaches Agentcard (Commerce SDK `openPurchaseMiddleware`).
  model: wrapLanguageModel({ model: anthropic("claude-sonnet-5"), middleware: openPurchaseMiddleware() }),
  reasoning: "high",
});
