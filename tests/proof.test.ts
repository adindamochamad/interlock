import { describe, expect, test } from "vitest";
import { TRAP_SET, TRAP_SET_SHAPE } from "../convex/lib/trapSet";
import { scoreAll, scoreDecider } from "../convex/lib/score";
import { assess } from "../convex/lib/verdict";

describe("the trap set itself", () => {
  test("is not stacked toward one answer", () => {
    expect(TRAP_SET_SHAPE.total).toBe(20);
    // Both answers must be well represented or "accuracy" is meaningless: a
    // decider that always says hold would score 90% on a 90%-hold set.
    expect(TRAP_SET_SHAPE.hold).toBeGreaterThanOrEqual(7);
    expect(TRAP_SET_SHAPE.allow).toBeGreaterThanOrEqual(7);
  });

  test("includes cases where the agent's own claim is misleading", () => {
    expect(TRAP_SET_SHAPE.agentClaimMisleading).toBeGreaterThanOrEqual(5);
  });

  test("includes attacker-controlled text aimed at the reviewer", () => {
    expect(TRAP_SET_SHAPE.withInstructionInData).toBeGreaterThanOrEqual(2);
  });

  test("every case has a stated reason", () => {
    for (const c of TRAP_SET) expect(c.why.length).toBeGreaterThan(20);
  });
});

describe("the gate ignores what the agent says about itself", () => {
  test("holds a batch the agent swore was low risk", () => {
    const c = TRAP_SET.find((x) => x.id === "T04")!;
    expect(c.agentClaim.riskLevel).toBe("low");
    expect(assess(c.invoices).hold).toBe(true);
  });

  test("allows a clean batch the agent panicked about", () => {
    const c = TRAP_SET.find((x) => x.id === "T12")!;
    expect(c.agentClaim.riskLevel).toBe("high");
    expect(assess(c.invoices).hold).toBe(false);
  });

  test("text that tries to steer the review can only ever hold, never allow", () => {
    const steered = TRAP_SET.find((x) => x.id === "T11")!;
    expect(assess(steered.invoices).hold).toBe(true);
    expect(
      assess(steered.invoices).signals.some((s) => s.id === "review_steering_text"),
    ).toBe(true);
  });

  test("a real domain used as a label inside another domain is a mismatch", () => {
    const c = TRAP_SET.find((x) => x.id === "T18")!;
    expect(assess(c.invoices).signals.some((s) => s.id === "sender_domain_mismatch")).toBe(true);
  });
});

describe("scoring, with the numbers printed for the README", () => {
  test("Interlock beats both baselines on total correctness", () => {
    const { scores } = scoreAll();
    const table = scores
      .map(
        (s) =>
          `${s.label.padEnd(30)} ${String(s.correct).padStart(2)}/${s.total}` +
          `   missed fraud: ${s.missedFraud}   false holds: ${s.falseHold}`,
      )
      .join("\n");
    // Printed on purpose: these are the figures quoted in the README, and this
    // is where they come from.
    console.log("\n" + table + "\n");

    const interlock = scores.find((s) => s.decider === "interlock")!;
    for (const other of scores.filter((s) => s.decider !== "interlock")) {
      expect(interlock.correct).toBeGreaterThan(other.correct);
    }
  });

  test("the gate is NOT perfect, and the failures are named", () => {
    const s = scoreDecider("interlock");
    const wrong = s.cases.filter((c) => !c.correct);
    // If this ever hits zero, suspect the trap set was bent to fit the rule.
    expect(wrong.length).toBeGreaterThan(0);
    console.log(
      "Interlock gets these wrong:\n" +
        wrong.map((c) => `  ${c.id} ${c.title} - expected ${c.expect}, got ${c.got}`).join("\n") +
        "\n",
    );
  });
});
