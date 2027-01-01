/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agent from "../agent.js";
import type * as agentDb from "../agentDb.js";
import type * as agentRuns from "../agentRuns.js";
import type * as authz from "../authz.js";
import type * as demo from "../demo.js";
import type * as events from "../events.js";
import type * as firecrawl from "../firecrawl.js";
import type * as gate from "../gate.js";
import type * as lib_assemblyai from "../lib/assemblyai.js";
import type * as lib_citations from "../lib/citations.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_gate from "../lib/gate.js";
import type * as lib_keywords from "../lib/keywords.js";
import type * as lib_quorum from "../lib/quorum.js";
import type * as lib_score from "../lib/score.js";
import type * as lib_sentry from "../lib/sentry.js";
import type * as lib_trapSet from "../lib/trapSet.js";
import type * as lib_verdict from "../lib/verdict.js";
import type * as members from "../members.js";
import type * as policies from "../policies.js";
import type * as proof from "../proof.js";
import type * as proposals from "../proposals.js";
import type * as quorum from "../quorum.js";
import type * as replay from "../replay.js";
import type * as reporting from "../reporting.js";
import type * as treg from "../treg.js";
import type * as voice from "../voice.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agent: typeof agent;
  agentDb: typeof agentDb;
  agentRuns: typeof agentRuns;
  authz: typeof authz;
  demo: typeof demo;
  events: typeof events;
  firecrawl: typeof firecrawl;
  gate: typeof gate;
  "lib/assemblyai": typeof lib_assemblyai;
  "lib/citations": typeof lib_citations;
  "lib/env": typeof lib_env;
  "lib/gate": typeof lib_gate;
  "lib/keywords": typeof lib_keywords;
  "lib/quorum": typeof lib_quorum;
  "lib/score": typeof lib_score;
  "lib/sentry": typeof lib_sentry;
  "lib/trapSet": typeof lib_trapSet;
  "lib/verdict": typeof lib_verdict;
  members: typeof members;
  policies: typeof policies;
  proof: typeof proof;
  proposals: typeof proposals;
  quorum: typeof quorum;
  replay: typeof replay;
  reporting: typeof reporting;
  treg: typeof treg;
  voice: typeof voice;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  staticHosting: import("@convex-dev/static-hosting/_generated/component.js").ComponentApi<"staticHosting">;
  treg: import("@listeningkit/treg/_generated/component.js").ComponentApi<"treg">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
