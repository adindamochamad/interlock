import { mutation, query } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { actorOrgOf, isSandbox } from "./authz";
import { policyFor } from "./policies";

/**
 * The public API surface a non-Interlock agent wires into.
 *
 * Why this file exists. `proposals.propose` already writes a pending proposal
 * and `policies.policyFor` already lets a learned rule short-circuit before a
 * human is ever woken — but the shape of that pair assumes the caller is the
 * Interlock app: a run exists already, the guest/auth distinction has been
 * sorted out further up, and the caller reads the proposal back out of the db
 * to learn what happened. For a Mastra / LangGraph / AI SDK / raw Anthropic
 * agent some other team is building, the useful API is a single call that
 *
 *   - authenticates the caller,
 *   - creates (or reuses) a run so every gated call is auditable,
 *   - asks `policyFor` whether a standing rule already decided,
 *   - writes the proposal, and
 *   - returns { status, decisionId, policy? }
 *
 * so their destructive tool executor is three lines: call the gate, branch on
 * `status`, poll `decisionId` if it's pending. Nothing here REWRITES
 * propose/decide — it composes them.
 *
 * Fail-open is the trap this avoids. If the caller is not authenticated and
 * is not in a public sandbox, we throw a clear error, we do not silently
 * treat "no identity" as "implicit approver", and we do not paper over a
 * misconfigured JWT. Autonomy is earned and revocable, not leaked.
 */

/** What `interlock.gate(ctx, ...)` sends over the wire. */
const requestArgs = v.object({
  /**
   * The org this gate call belongs to. Signed-in callers: pass your WorkOS
   * org id (we cross-check it against the verified token). Guests:
   * pass a sandbox id (`demo:<yours>`). Private-per-user orgs work too.
   */
  org: v.string(),
  /** Tool id — the destructive action you are asking a human to release. */
  action: v.string(),
  /** Whatever your tool would pass to its real implementation. */
  args: v.any(),
  /** Human-readable one-line reason. Goes on the approval card. */
  reason: v.string(),
  /** Risk as YOU estimate it; a human still decides. Defaults to "medium". */
  riskLevel: v.optional(
    v.union(v.literal("low"), v.literal("medium"), v.literal("high")),
  ),
  /**
   * How many records this would touch — used by the trust ledger to compare
   * against `minAffected` on a standing rule. A call affecting fewer records
   * than the rule learned from is NOT auto-blocked: the human taught us a
   * threshold, not a ceiling.
   */
  affectedCount: v.optional(v.number()),
  /** USD the call would move. Defaults to 0 (non-financial actions). */
  estimatedSpendUsd: v.optional(v.number()),
  /** Attach to an existing run instead of minting a fresh one. */
  runId: v.optional(v.id("agentRuns")),
});

export const request = mutation({
  args: requestArgs,
  handler: async (
    ctx,
    a,
  ): Promise<{
    status: "approved" | "rejected" | "pending";
    decisionId: Id<"proposals">;
    policy?: { condition: string; rationale: string };
  }> => {
    // Authentication — the one place this surface differs from
    // `proposals.propose`, which is open because proposing nothing-yet cannot
    // hurt. This surface is called BY other teams' agents, so we require the
    // caller to name who they are: either a verified WorkOS identity that
    // matches the passed org, or a public sandbox.
    const identity = await ctx.auth.getUserIdentity();
    let createdBy: string;
    if (identity) {
      const theirOrg = actorOrgOf(identity as never);
      if (a.org !== theirOrg) {
        throw new Error(
          "Passed `org` disagrees with the signed-in identity — refusing rather than guessing which one you meant.",
        );
      }
      createdBy = identity.email ?? identity.subject ?? "unknown";
    } else {
      if (!isSandbox(a.org)) {
        throw new Error(
          "Not authenticated — sign in with WorkOS, or pass a public sandbox `org` like demo:<your-id>.",
        );
      }
      createdBy = "guest";
    }

    const affectedCount = a.affectedCount ?? 1;
    const estimatedSpendUsd = a.estimatedSpendUsd ?? 0;
    const riskLevel = a.riskLevel ?? "medium";

    /**
     * Mint a run on demand. We do this BEFORE checking the policy so an
     * auto-blocked call still leaves an audit row — a standing rule silently
     * swallowing an agent's attempt is how you discover you don't have the
     * audit trail you thought you had.
     */
    async function ensureRun(
      initialStatus: "running" | "paused" | "aborted",
    ): Promise<Id<"agentRuns">> {
      if (a.runId) return a.runId;
      return await ctx.db.insert("agentRuns", {
        title: a.reason.slice(0, 120),
        scenario: `gate:${a.action}`,
        mode: "interlock",
        status: initialStatus,
        orgId: a.org,
        createdBy,
      });
    }

    // TRUST LEDGER — short-circuit without waking anyone.
    const rule = await policyFor(ctx, a.org, a.action, affectedCount);
    if (rule && rule.verdict === "auto_block") {
      const runId = await ensureRun("aborted");
      const proposalId = await ctx.db.insert("proposals", {
        runId,
        tool: a.action,
        args: a.args,
        summary: a.reason,
        riskLevel,
        estimatedSpendUsd,
        affectedCount,
        status: "rejected",
        decidedBy: "standing rule",
        decidedAt: Date.now(),
      });
      await ctx.db.insert("events", {
        runId,
        kind: "blocked",
        text: `\u{1f6e1} Auto-blocked by your standing rule: ${rule.condition}. No human was asked.`,
      });
      if (a.runId) await ctx.db.patch(a.runId, { status: "aborted" });
      return {
        status: "rejected",
        decisionId: proposalId,
        policy: { condition: rule.condition, rationale: rule.rationale },
      };
    }
    if (rule && rule.verdict === "auto_allow") {
      // Earned autonomy: the human already taught us this shape of action is
      // fine here. Skip the human, log why, return approved with a decisionId
      // so the caller's tool can run. Deliberately NO ctx.scheduler.runAfter
      // into treg.execute — an auto-allowed call runs in the caller's agent,
      // not in Interlock's own executor.
      const runId = await ensureRun("running");
      const proposalId = await ctx.db.insert("proposals", {
        runId,
        tool: a.action,
        args: a.args,
        summary: a.reason,
        riskLevel,
        estimatedSpendUsd,
        affectedCount,
        status: "approved",
        decidedBy: "standing rule",
        decidedAt: Date.now(),
      });
      await ctx.db.insert("events", {
        runId,
        kind: "decision",
        text: `\u2705 Auto-approved by your standing rule: ${rule.condition}. No human was asked.`,
      });
      return {
        status: "approved",
        decisionId: proposalId,
        policy: { condition: rule.condition, rationale: rule.rationale },
      };
    }

    // No rule — a human must decide.
    const runId = await ensureRun("paused");
    const proposalId = await ctx.db.insert("proposals", {
      runId,
      tool: a.action,
      args: a.args,
      summary: a.reason,
      riskLevel,
      estimatedSpendUsd,
      affectedCount,
      simulated: true, // the caller runs the real tool after approve; this side is a record
      status: "pending",
    });
    await ctx.db.insert("events", {
      runId,
      kind: "proposal",
      text: `\u23f8 Awaiting human approval: ${a.reason}`,
    });
    if (a.runId) await ctx.db.patch(a.runId, { status: "paused" });
    return { status: "pending", decisionId: proposalId };
  },
});

/**
 * Poll what a decision has become.
 *
 * The caller's agent got a `decisionId` back from `request`. Subscribe this
 * query (Convex will push) or poll it in a loop — once it flips to approved,
 * run your real tool; if it flips to rejected, stop and tell the user why.
 *
 * Returns `unknown` for a decisionId that does not exist, rather than
 * throwing: a polling loop should not crash on a stale id.
 */
export const poll = query({
  args: { decisionId: v.id("proposals") },
  handler: async (
    ctx,
    { decisionId },
  ): Promise<{
    status: "pending" | "approved" | "rejected" | "unknown";
    decidedBy?: string;
    decidedAt?: number;
  }> => {
    const p = await ctx.db.get(decisionId);
    if (!p) return { status: "unknown" };
    return {
      status: p.status,
      decidedBy: p.decidedBy,
      decidedAt: p.decidedAt,
    };
  },
});
