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
import type * as lib_env from "../lib/env.js";
import type * as lib_sentry from "../lib/sentry.js";
import type * as policies from "../policies.js";
import type * as proposals from "../proposals.js";
import type * as replay from "../replay.js";
import type * as reporting from "../reporting.js";
import type * as treg from "../treg.js";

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
  "lib/env": typeof lib_env;
  "lib/sentry": typeof lib_sentry;
  policies: typeof policies;
  proposals: typeof proposals;
  replay: typeof replay;
  reporting: typeof reporting;
  treg: typeof treg;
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
};
