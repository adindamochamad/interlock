import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { DEMO_ORG, actorOrgOf } from "./proposals";

export const start = mutation({
  args: {
    title: v.string(),
    scenario: v.string(),
    mode: v.union(v.literal("autopilot"), v.literal("interlock")),
    orgId: v.string(),
    createdBy: v.string(),
  },
  handler: async (ctx, a) => {
    return await ctx.db.insert("agentRuns", { ...a, status: "running" });
  },
});

export const get = query({
  args: { runId: v.id("agentRuns") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.orgId === DEMO_ORG) return run;
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || actorOrgOf(identity as never) !== run.orgId) return null;
    return run;
  },
});

// Org-scoped via the by_org index: the public demo sandbox is visible to
// everyone, and a signed-in caller additionally sees their OWN org's runs —
// never another organization's.
export const list = query({
  args: {},
  handler: async (ctx) => {
    const demo = await ctx.db
      .query("agentRuns")
      .withIndex("by_org", (q) => q.eq("orgId", DEMO_ORG))
      .order("desc")
      .take(50);
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return demo;
    const actorOrg = actorOrgOf(identity as never);
    if (actorOrg === DEMO_ORG) return demo;
    const mine = await ctx.db
      .query("agentRuns")
      .withIndex("by_org", (q) => q.eq("orgId", actorOrg))
      .order("desc")
      .take(50);
    return [...mine, ...demo]
      .sort((a, b) => b._creationTime - a._creationTime)
      .slice(0, 50);
  },
});
