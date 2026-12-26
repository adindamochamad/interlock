import { defineApp } from "convex/server";
import { v } from "convex/values";
import treg from "@listeningkit/treg/convex.config";

// Register the official treg.to Convex component. Components are isolated from
// the app's environment, so the deployment's TREG_TOKEN must be bound into the
// component here. It exposes spend-capped tool execution + an audit ledger.
const app = defineApp({
  env: {
    TREG_TOKEN: v.optional(v.string()),
  },
});
app.use(treg, { env: { TREG_TOKEN: app.env.TREG_TOKEN } });
export default app;
