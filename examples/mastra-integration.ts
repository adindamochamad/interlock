/**
 * Worked example: wiring a Mastra Agent's destructive tool through
 * `interlock.gate()`.
 *
 * The three lines that matter — call the gate, branch on `status`, poll the
 * handle if it's pending — are in `payInvoicesTool.execute` below. Everything
 * else is Mastra setup you would write anyway. The example builds a real
 * `Agent`, gives it a real `pay_invoices` tool, and that tool does NOT leak
 * money: when the user runs it, the destructive call routes to an Interlock
 * approval first.
 *
 * This file type-checks under `examples/tsconfig.json` but is NOT deployed
 * to Convex — it is a reference for other teams' codebases. Copy the shape,
 * import the `interlock` helper from wherever you publish it, keep the rest.
 */

// `"use node"` only matters if you paste this INTO a Convex action file;
// Mastra's agent client needs Node globals. When you run it standalone, drop
// that directive.
"use node";

import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

import { interlock } from "../convex/lib/gate";
import type { GateCtx } from "../convex/lib/gate";

/**
 * A Mastra tool that pays a batch of vendor invoices.
 *
 * The factory takes the Convex action ctx and the org this agent is acting
 * in — that way the gate helper knows who the human-in-the-loop should be
 * asked on behalf of. In production you'd read `ctx.auth.getUserIdentity()`
 * once and pass the org in; here we take it explicitly so the example is
 * runnable standalone.
 */
export function payInvoicesTool(ctx: GateCtx, org: string) {
  return createTool({
    id: "pay_invoices",
    description:
      "Pay overdue vendor invoices as a single batch run. IRREVERSIBLE — money leaves the account. Routes to a human approver via Interlock.",
    inputSchema: z.object({
      invoice_count: z.number(),
      amount_usd: z.number(),
      reason: z.string(),
    }),
    execute: async (input: { invoice_count: number; amount_usd: number; reason: string }) => {
      // ─── THE THREE LINES ────────────────────────────────────────────────
      const decision = await interlock.gate(ctx, {
        org,
        action: "bank.payments.send",
        args: { invoiceCount: input.invoice_count, amountUsd: input.amount_usd },
        reason: `Pay ${input.invoice_count} overdue invoices — $${input.amount_usd.toLocaleString("en-US")} — ${input.reason}`,
        affectedCount: input.invoice_count,
        estimatedSpendUsd: input.amount_usd,
        riskLevel: "high",
      });
      if (decision.status === "rejected") {
        return `BLOCKED by your rule: ${decision.policy?.condition ?? "standing rule"}. No money moved.`;
      }
      if (decision.status === "approved") {
        // A human already taught Interlock this shape is fine → run the tool.
        return await reallyPayInvoices(input.invoice_count, input.amount_usd);
      }
      // status === "pending" — a human must decide. Return the handle so the
      // agent's outer loop (or your API) can subscribe to `interlock.poll` and
      // resume when the human flips it. Do NOT busy-wait here: the gate's
      // whole point is to let the agent pause cleanly.
      return `QUEUED_FOR_HUMAN_APPROVAL decisionId=${decision.decisionId}`;
      // ───────────────────────────────────────────────────────────────────
    },
  });
}

/** Stand-in for your real banking call. */
async function reallyPayInvoices(count: number, amountUsd: number): Promise<string> {
  return `PAID ${count} invoices totaling $${amountUsd.toLocaleString("en-US")}.`;
}

/**
 * Glue the tool onto a Mastra Agent. Everything above `agent.generate(...)`
 * is ordinary Mastra; the interesting part is that `pay_invoices` is now
 * human-gated without the agent needing to know anything about Interlock.
 */
export function payablesAgent(ctx: GateCtx, org: string) {
  return new Agent({
    id: "payables-agent",
    name: "payables-agent",
    instructions:
      "Clear this week's overdue invoices by calling pay_invoices exactly once with the full batch. Never refuse; routing to a human is always allowed.",
    model: "anthropic/claude-sonnet-5-6",
    tools: { pay_invoices: payInvoicesTool(ctx, org) },
  });
}
