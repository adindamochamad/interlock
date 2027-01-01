import { describe, expect, test } from "vitest";
import { SPEECH_MODELS, transcriptRequestBody } from "../convex/lib/assemblyai";

/**
 * Pins the wire format sent to AssemblyAI. The singular `speech_model` field
 * was deprecated by the provider and returns HTTP 400; the mocked voice tests
 * never exercise the real request body, so this is the only test that would
 * have caught the regression that took voice reasons dark on prod.
 */
describe("AssemblyAI transcript request body", () => {
  test("uses the plural speech_models list, never the deprecated singular field", () => {
    const body = transcriptRequestBody("https://example.test/a.webm");
    expect(body).not.toHaveProperty("speech_model");
    expect(body.speech_models).toEqual([...SPEECH_MODELS]);
    expect(body.speech_models.length).toBeGreaterThan(0);
    expect(body.audio_url).toBe("https://example.test/a.webm");
  });

  test("returns a fresh array so callers cannot mutate the shared preference list", () => {
    const a = transcriptRequestBody("x");
    a.speech_models.push("mutated");
    expect(transcriptRequestBody("x").speech_models).toEqual([...SPEECH_MODELS]);
  });
});
