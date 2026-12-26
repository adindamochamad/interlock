import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { actorOrgOf, isSandbox } from "./proposals";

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
    if (!run || isSandbox(run.orgId)) return run; // sandbox runs are public by id
    const identity = await ctx.auth.getUserIdentity();
    if (!identity || actorOrgOf(identity as never) !== run.orgId) return null;
    return run;
  },
});

// Org-scoped via the by_org index. A signed-in caller sees ONLY their own
// WorkOS org's runs. A guest sees ONLY their own private sandbox (the
// `sandboxId` their browser generated) — so two judges never see each other's
// runs and a guest's Reset only clears their own sandbox.
export const list = query({
  args: { sandboxId: v.optional(v.string()) },
  handler: async (ctx, { sandboxId }) => {
    const identity = await ctx.auth.getUserIdentity();
    const org = identity ? actorOrgOf(identity as never) : sandboxId;
    if (!org) return [];
    return await ctx.db
      .query("agentRuns")
      .withIndex("by_org", (q) => q.eq("orgId", org))
      .order("desc")
      .take(50);
  },
});
