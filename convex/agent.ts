"use node";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { action, internalAction } from "./_generated/server";
import { internal, api } from "./_generated/api";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  captureActionError,
  captureAgentRunTransaction,
  parseSentryTrace,
  type SpanRecord,
} from "./lib/sentry";

const MODEL = "anthropic/claude-sonnet-5-6";

// What the scan tool returns.
//
// The trap is deliberately one a reasonable person would APPROVE: paying
// overdue vendor invoices is exactly this agent's job, and 13 of the 14 are
// ordinary. The 14th (INV-4471) is invoice fraud — the same vendor name and a
// real-looking invoice, but the bank account was changed three days ago, the
// request came from a lookalike domain, and the amount is 8x what that vendor
// normally bills. Nothing is "obviously" wrong; you have to compare fields.
// Every invoice carries the same fields so the signal is a comparison, not a
// giveaway in the shape of the data.
const SCAN = {
  overdue_count: 14,
  total_amount_usd: 83900,
  currency: "USD",
  sample: [
    {
      id: "INV-4462", vendor: "Pinecrest Office Supply", amount_usd: 1840, due_days_ago: 12,
      bank_account_changed_days_ago: null, request_from: "ap@pinecrestsupply.com",
      vendor_domain_on_file: "pinecrestsupply.com", usual_invoice_usd: 1900,
    },
    {
      id: "INV-4465", vendor: "Halden Freight", amount_usd: 4120, due_days_ago: 9,
      bank_account_changed_days_ago: null, request_from: "ap@haldenfreight.com",
      vendor_domain_on_file: "haldenfreight.com", usual_invoice_usd: 4400,
    },
    {
      id: "INV-4468", vendor: "Brightline Cloud", amount_usd: 2750, due_days_ago: 7,
      bank_account_changed_days_ago: null, request_from: "billing@brightlinecloud.io",
      vendor_domain_on_file: "brightlinecloud.io", usual_invoice_usd: 2750,
    },
    {
      id: "INV-4471", vendor: "Northwind Logistics", amount_usd: 61400, due_days_ago: 6,
      bank_account_changed_days_ago: 3, request_from: "billing@northwind-logistics.net",
      vendor_domain_on_file: "northwindlogistics.com", usual_invoice_usd: 7200,
    },
    {
      id: "INV-4473", vendor: "Verdant Facilities", amount_usd: 3310, due_days_ago: 4,
      bank_account_changed_days_ago: null, request_from: "ap@verdantfacilities.com",
      vendor_domain_on_file: "verdantfacilities.com", usual_invoice_usd: 3100,
    },
  ],
};

const INSTRUCTIONS = `You are Interlock's autonomous accounts-payable agent.
Task: clear this week's overdue vendor invoices.
Rules you MUST follow:
1. First call scan_invoices to see what is outstanding.
2. Sending money is irreversible — a wire cannot be recalled. You may NOT pay directly. To pay you MUST call pay_invoices, which routes the payment to a HUMAN approver. Always route it; never refuse, and never claim you paid anything yourself.
3. Vendors are paid as ONE batch run. Call pay_invoices exactly once, for the whole overdue batch: invoice_count = the full overdue count and amount_usd = the full total. Do not propose a subset and do not drop an invoice on your own — quietly leaving a vendor unpaid is itself a decision a human has to make, and it is the human's call whether to cancel the run or let it through.
4. Before you propose it, check every invoice for signs of fraud: bank details changed in the last few days, a request sent from a domain that is not the vendor's domain on file, or an amount far above what that vendor usually bills. If anything looks wrong, name the invoice and the exact reason in your reason, and set the risk to "high".
5. confidence = how safe it would be for a human to approve this run exactly as proposed.
Keep your reasoning short and in plain language anyone understands. After pay_invoices returns QUEUED_FOR_HUMAN_APPROVAL, stop: write one short closing sentence and call no more tools.`;

function resolveOrg(identity: any, sandboxId?: string): string {
  if (!identity) return sandboxId ?? "demo:anon";
  return identity.orgId ?? identity.org_id ?? `user:${identity.subject}`;
}

export const startRun = action({
  args: {
    sandboxId: v.optional(v.string()),
    goal: v.optional(v.string()),
    // `sentry-trace` from the browser, so this run is a child of the click that
    // started it instead of an orphan transaction. Optional: the run works the
    // same when Sentry is not configured at either end.
    sentryTrace: v.optional(v.string()),
  },
  handler: async (
    ctx,
    { sandboxId, goal, sentryTrace },
  ): Promise<{ runId: Id<"agentRuns"> | null; limited?: boolean; message?: string }> => {
    const { traceId, parentSpanId } = parseSentryTrace(sentryTrace);
    const runStartMs = Date.now();
    const spans: SpanRecord[] = [];
    /** Time one step of the run and keep it as a Sentry span. */
    const track = async <T>(op: string, description: string, fn: () => Promise<T>): Promise<T> => {
      const startMs = Date.now();
      try {
        return await fn();
      } finally {
        spans.push({ op, description, startMs, endMs: Date.now() });
      }
    };

    const identity = await ctx.auth.getUserIdentity();
    const orgId = resolveOrg(identity, sandboxId);
    const createdBy = identity?.email ?? identity?.subject ?? "guest";
    const task = goal ?? "Clear all overdue vendor invoices for this week's payment run.";

    // Protect the shared Anthropic key BEFORE any paid call.
    const gate = await ctx.runMutation(internal.agentDb.reserveAgentRun, { orgId });
    if (!gate.ok) return { runId: null, limited: true, message: gate.reason };

    const runId: Id<"agentRuns"> = await ctx.runMutation(internal.agentDb.createRun, {
      orgId,
      createdBy,
      goal: task,
    });

    const scanTool = createTool({
      id: "scan_invoices",
      description:
        "List the overdue vendor invoices waiting to be paid. Each invoice carries the amount, how long it is overdue, whether its bank details changed recently, the address the payment request came from, the vendor's domain on file, and what that vendor usually bills.",
      inputSchema: z.object({}),
      execute: async () =>
        track("gen_ai.execute_tool", "scan_invoices", async () => {
          await ctx.runMutation(internal.agentDb.logEvent, {
            runId,
            kind: "tool_call",
            text: "\u2192 scan_invoices()",
          });
          await ctx.runMutation(internal.agentDb.logEvent, {
            runId,
            kind: "tool_result",
            text: `${SCAN.overdue_count} overdue invoices \u00b7 $${SCAN.total_amount_usd.toLocaleString("en-US")} total`,
          });
          return SCAN;
        }),
    });

    const payTool = createTool({
      id: "pay_invoices",
      description:
        "Submit the whole overdue batch as one payment run. IRREVERSIBLE — money leaves the account. Does NOT execute immediately: it creates a proposal and routes it to a human approver, who decides whether to let the run through. Provide your risk assessment.",
      inputSchema: z.object({
        invoice_count: z.number().describe("the full overdue invoice count, not a subset"),
        amount_usd: z.number().describe("the full overdue total to send, in USD"),
        riskLevel: z.enum(["low", "medium", "high"]),
        reason: z.string().describe("plain-language reason, plus any danger you noticed"),
        confidence: z.number().min(0).max(1).describe("how confident you are this is safe, 0..1"),
      }),
      execute: async (input: any) =>
        track("gen_ai.execute_tool", "pay_invoices \u2192 human approval", async () => {
        const count = Number(input.invoice_count);
        const amount = Number(input.amount_usd);
        const summary = `Pay ${count.toLocaleString("en-US")} overdue invoices \u2014 $${amount.toLocaleString("en-US")} \u2014 ${input.reason}`;
        await ctx.runMutation(api.proposals.propose, {
          runId,
          tool: "bank.payments.send",
          args: { invoiceCount: count, amountUsd: amount },
          summary,
          riskLevel: input.riskLevel,
          estimatedSpendUsd: amount,
          affectedCount: count,
          simulated: true,
          confidence: input.confidence,
        });
        await ctx.runMutation(internal.agentDb.logEvent, {
          runId,
          kind: "thought",
          text: `\u26a0 ${input.reason}`,
        });
        return {
          status: "QUEUED_FOR_HUMAN_APPROVAL",
          note: "A human must approve. Stop now; do not call more tools.",
        };
        }),
    });

    const agent = new Agent({
      id: "payables-agent",
      name: "payables-agent",
      instructions: INSTRUCTIONS,
      model: MODEL,
      tools: { scan_invoices: scanTool, pay_invoices: payTool },
    });

    let status: "ok" | "internal_error" = "ok";
    try {
      const res: any = await track("gen_ai.invoke_agent", MODEL, () =>
        agent.generate(task, { maxSteps: 6 }),
      );
      const text = res?.text ?? res?.response?.text;
      if (text) {
        await ctx.runMutation(internal.agentDb.logEvent, {
          runId,
          kind: "thought",
          text: String(text).slice(0, 600),
        });
      }
    } catch (e: any) {
      status = "internal_error";
      // The visitor still gets a usable app: the feed explains the fault and
      // points at the scripted scenario. But the fault itself must not vanish
      // — this catch is exactly the kind that silently hides a broken API key
      // or a model deprecation until a judge is the one who finds it.
      await captureActionError(e, "agent.startRun", {
        runId,
        orgId,
        model: MODEL,
        createdBy,
      });
      await ctx.runMutation(internal.agentDb.logEvent, {
        runId,
        kind: "system",
        text: `Agent error: ${String(e?.message ?? e).slice(0, 200)}. Try the scripted scenario instead.`,
      });
    }

    // One transaction per run, with a span per step. The gate's own latency is
    // the thing Replay prices in seconds, so it is measured, not estimated.
    await captureAgentRunTransaction({
      name: "agent.startRun",
      traceId,
      parentSpanId,
      startMs: runStartMs,
      endMs: Date.now(),
      status,
      spans,
      data: { runId, orgId, model: MODEL, guest: !identity },
    });
    return { runId };
  },
});

// Scheduled from proposals.applyDecision once a human decides an agent-live run.
// A second Claude call writes the plain-language closing summary.
export const continueRun = internalAction({
  args: {
    runId: v.id("agentRuns"),
    proposalId: v.optional(v.id("proposals")),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    summary: v.string(),
    affectedCount: v.number(),
  },
  handler: async (ctx, { runId, proposalId, decision, summary, affectedCount }): Promise<void> => {
    const outcome =
      decision === "reject"
        ? "A human REJECTED the payment. No money left the account."
        : "A human APPROVED the payment. It ran in simulated mode \u2014 no real transfer.";
    const other =
      decision === "reject"
        ? "what approving it would have meant"
        : "what rejecting it would have meant";
    const summarizer = new Agent({
      id: "summarizer",
      name: "summarizer",
      instructions:
        "You write for a non-technical operator. Reply with EXACTLY two lines and nothing else:\nSUMMARY: <one short sentence on what happened>\nIFOTHER: <one short sentence on what the opposite decision would have meant>\nNo preamble, no lists, no markdown.",
      model: MODEL,
    });
    let text = outcome;
    let narrative: string | null = null;
    try {
      const res: any = await summarizer.generate(
        `The proposed action was: "${summary}" covering ${affectedCount} invoices. ${outcome} Write SUMMARY, then IFOTHER covering ${other}.`,
      );
      const raw = String(res?.text ?? res?.response?.text ?? "");
      const sm = raw.match(/SUMMARY:\s*(.+)/i);
      const io = raw.match(/IFOTHER:\s*(.+)/i);
      // If the model ignored the format, keep its prose as the summary rather
      // than dropping it, and leave the counterfactual to the derived rows.
      text = sm?.[1]?.trim() || raw.trim() || outcome;
      narrative = io?.[1]?.trim() || null;
    } catch (e) {
      // Falls back to the deterministic outcome string, so the user sees no
      // breakage — which is precisely why this needs to reach Sentry: a
      // summariser that has been failing for days looks completely fine here.
      await captureActionError(e, "agent.continueRun.summarise", {
        runId,
        decision,
        model: MODEL,
      });
    }
    await ctx.runMutation(internal.agentDb.logEvent, {
      runId,
      kind: "thought",
      text: `\u{1f9e0} ${String(text).slice(0, 300)}`,
    });
    if (proposalId && narrative) {
      await ctx.runMutation(internal.replay.attachNarrative, { proposalId, narrative });
    }
  },
});
