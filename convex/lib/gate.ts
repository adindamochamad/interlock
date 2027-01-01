/**
 * `interlock.gate(ctx, action)` — the drop-in helper.
 *
 * What it gives an outside agent. A Mastra / LangGraph / AI SDK / raw
 * Anthropic-SDK agent's destructive tool executor becomes three lines: call
 * the gate, branch on `status`, poll the handle if it's pending. The gate
 * takes care of the trust ledger short-circuit, the audit row, the run,
 * and the proposal.
 *
 * This file is a thin façade — the real work happens in `convex/gate.ts`
 * (the mutation/query surface). Keeping the façade here, in `lib/`, is so a
 * caller reading the "wire it in" example in the README can import one
 * symbol and does not need to know the internal layout of Interlock's
 * Convex modules.
 *
 *     import { interlock } from "interlock/lib/gate";
 *     const decision = await interlock.gate(ctx, {
 *       org, action: "bank.payments.send", args, reason: "Pay 14 invoices",
 *     });
 *     if (decision.status === "rejected") return { blocked: decision.policy };
 *     if (decision.status === "pending")  return { pending: decision.decisionId };
 *     await reallyPay(args); // decision.status === "approved"
 */

import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";

/** Arguments you pass to `interlock.gate(ctx, ...)`. */
export interface GateInput {
  /** WorkOS org id for signed-in callers, or a sandbox id (demo:<x>) for guests. */
  org: string;
  /** Tool id — what destructive action you want a human to release. */
  action: string;
  /** Whatever your real tool would take as input, carried through to the audit. */
  args: unknown;
  /** One short sentence a human will read on the approval card. */
  reason: string;
  /** Your own risk estimate; a human still decides. Defaults to "medium". */
  riskLevel?: "low" | "medium" | "high";
  /** Records the call would touch — feeds the trust ledger's learned thresholds. */
  affectedCount?: number;
  /** USD the call would move. Defaults to 0. */
  estimatedSpendUsd?: number;
  /** Attach to an existing Interlock run instead of minting a fresh one. */
  runId?: Id<"agentRuns">;
}

/** What `interlock.gate(ctx, ...)` returns. */
export interface GateDecision {
  /**
   * `approved`   — a standing rule already said yes; run your real tool now.
   * `rejected`   — a standing rule (or, later, a human) said no; stop.
   * `pending`    — waiting on a human; poll `decisionId` until it flips.
   */
  status: "approved" | "rejected" | "pending";
  /** The proposal id; pass to `interlock.poll(ctx, decisionId)` to watch it. */
  decisionId: Id<"proposals">;
  /**
   * When a learned standing rule decided this, the rule itself — so the
   * caller can say "your rule 'bank.payments.send affecting 10+ records'
   * auto-blocked this" instead of a generic refusal.
   */
  policy?: { condition: string; rationale: string };
}

/** The current state a `decisionId` is in. `unknown` means stale id. */
export interface GateStatus {
  status: "pending" | "approved" | "rejected" | "unknown";
  decidedBy?: string;
  decidedAt?: number;
}

/**
 * The narrow context this helper needs: `runMutation` and `runQuery`.
 *
 * Deliberately not `GenericActionCtx<...>`: narrowing to the two methods we
 * actually call lets the caller pass a Convex action ctx OR a Mastra
 * tool-ctx carrying those methods OR a hand-rolled test double, without
 * pulling in the full Convex type surface. The Convex action ctx satisfies
 * this structurally.
 */
export type GateCtx = {
  runMutation: <Args, Ret>(
    fn: { _type: "mutation"; _args: Args; _returnType: Ret } | unknown,
    args: Args,
  ) => Promise<Ret>;
  runQuery: <Args, Ret>(
    fn: { _type: "query"; _args: Args; _returnType: Ret } | unknown,
    args: Args,
  ) => Promise<Ret>;
};

async function gate(ctx: GateCtx, input: GateInput): Promise<GateDecision> {
  // Cast: the `api.gate.request` reference is a Convex FunctionReference,
  // which is structurally assignable to the narrow shape above — the cast
  // is only to silence the generic inference.
  return (await ctx.runMutation(
    api.gate.request as never,
    input as never,
  )) as GateDecision;
}

async function poll(
  ctx: GateCtx,
  decisionId: Id<"proposals">,
): Promise<GateStatus> {
  return (await ctx.runQuery(
    api.gate.poll as never,
    { decisionId } as never,
  )) as GateStatus;
}

/**
 * The public namespace another team's agent code imports.
 *
 * Named `interlock` so the call site reads as `interlock.gate(ctx, ...)` —
 * that reads clearly in someone else's codebase where this is one of many
 * imports, and matches how the README and the example show it.
 */
export const interlock = { gate, poll };
