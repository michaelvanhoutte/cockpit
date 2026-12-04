import type {
  Ai,
  D1Database,
  DurableObjectNamespace,
  KVNamespace,
  Queue,
  R2Bucket,
} from '@cloudflare/workers-types';
import type { Connector } from '@cockpit/connector-sdk';
import type { AccountStoreRpc } from './accounts/rpc.js';
import type { EnrichmentJob } from './jobs/enrichment.js';

/**
 * Worker bindings. Extended as queues/secrets land (architecture, "Background
 * jobs" and "Security").
 *
 * `DB` is the register - which accounts exist - and nothing else. `ACCOUNT`
 * names a *namespace*, not one account's store: every account is reached by
 * name inside it at runtime, so no account is ever named in configuration and
 * adding one needs no deploy.
 */
export interface Env {
  DB: D1Database;
  ACCOUNT: DurableObjectNamespace<AccountStoreRpc>;
  /**
   * Work deferred out of a request, so nothing a person waits for waits on a
   * model call (architecture, "Background jobs"). One queue per environment,
   * because `queues` is not inheritable and staging must not consume
   * production's messages.
   */
  ENRICHMENT: Queue<EnrichmentJob>;
  /**
   * The bytes of every attachment an Item holds ("Attach a file to an item",
   * issue 441) - the account's own store carries the metadata (filename,
   * size, type) and never the bytes themselves. Unlike `ACCOUNT`, this names
   * one bucket rather than a per-account namespace: R2 keys are already
   * account- and item-scoped (`apps/api/src/domain/attachments.ts`), so one
   * bucket is every account's, the same way one D1 database is every
   * account's register.
   *
   * R2 has a full local simulator, unlike Workers AI, so this is bound for
   * real on every stack - `pnpm dev`, the browser suite and CI alike - with
   * nothing to stand in for it.
   */
  ATTACHMENTS: R2Bucket;
  /**
   * Where the OAuth library keeps what it has handed apps connected to this
   * Cockpit ("Connect Claude to Cockpit, and capture an item from it", issue
   * 599): registered clients, grants, and tokens, the tokens only as hashes.
   * The name is the library's own and cannot be chosen.
   *
   * Like `ATTACHMENTS`, one namespace for every account, bound for real on
   * every stack - KV has a local simulator - and created per environment
   * before the first deploy that names it (docs/deployment.md, "Bootstrap
   * runbook"). Nothing in it is an account's work: losing it disconnects
   * every app, and each is connected again by adding it again. That includes
   * the two keys Cockpit adds of its own, when each grant last captured and when
   * it last read a Panel (`mcp/connected-apps.ts`).
   */
  OAUTH_KV: KVNamespace;
  /**
   * The OAuth library's helpers, put here by `worker.ts` before the
   * application runs - the library's own convention for code it does not
   * route. Typed as the two calls the application makes rather than as the
   * library's type, so `apps/web`, which compiles this file, never reaches the
   * library (`mcp/revoke.ts`).
   */
  OAUTH_PROVIDER?: {
    listUserGrants(
      userId: string,
      options?: { cursor?: string },
    ): Promise<{
      items: { id: string; createdAt: number; resource?: string | string[]; metadata?: unknown }[];
      cursor?: string;
    }>;
    revokeGrant(grantId: string, userId: string): Promise<void>;
  };
  /**
   * Workers AI, which reads what a note means so that one saying what another
   * one already said can be flagged ("Flag a captured note that says what
   * another one already said", issue 407).
   *
   * Optional in the type, and gated on nothing else: an environment without it
   * flags nothing and goes on taking every note, and `/health` reports the
   * fact. It is deliberately separate from `ANTHROPIC_API_KEY` below - an
   * environment that cannot clean a note up must still be able to flag a
   * duplicate.
   */
  AI?: Ai;
  /**
   * Reads meaning with a stand-in rather than with a model - words counted into
   * buckets, which is enough to drive the feature and nothing like enough to
   * prove what it flags (`src/embeddings/index.ts`).
   *
   * Set by the two local stacks and by nothing else (scripts/dev.mjs,
   * scripts/e2e-stack.mjs), because Workers AI has no local simulator and both
   * have to run without a Cloudflare account. Compared to the literal `'true'`
   * for the reason `GUEST_SIGN_IN` below is.
   */
  EMBEDDINGS_STAND_IN?: string;
  /**
   * Transcribes a recording with fixed text rather than with Whisper, for the
   * two local stacks that have no `AI` binding to reach it with
   * (`src/transcription/index.ts`, "Dictate in Write with Whisper", issue 1041).
   * Set by the same two and compared to the same literal `'true'` as
   * `EMBEDDINGS_STAND_IN` above.
   */
  TRANSCRIPTION_STAND_IN?: string;
  /**
   * Restates an Item as its own words with a mark that a stand-in did, rather
   * than asking a model (`src/ai/restate-stand-in.ts`, "Send to Claude: the prompt
   * adds instructions nobody asked for…", issue 2143). Set by the two local stacks
   * (scripts/dev.mjs, scripts/e2e-stack.mjs) and by nothing else, because they hold
   * no model key on purpose; compared to the literal 'true' as `EMBEDDINGS_STAND_IN` is.
   */
  RESTATE_STAND_IN?: string;
  /**
   * Names what a send asked from its first word, rather than asking a model
   * (`src/ai/ask-label-stand-in.ts`, "Send to Claude: a way of starting used on every send has to be typed every time…", issue 2144).
   * Set by the two local stacks (scripts/dev.mjs, scripts/e2e-stack.mjs) and by nothing else, for the reason
   * `RESTATE_STAND_IN` gives; compared to the literal 'true' as `EMBEDDINGS_STAND_IN` is.
   */
  LABEL_STAND_IN?: string;
  /**
   * Writes the same reply for any draft asked of Claude, rather than asking a
   * model (`src/ai/reply-stand-in.ts`, "Mail follow-up: Reply… in Gmail makes an
   * empty draft…", issue 1730). Set by the two local stacks (scripts/dev.mjs,
   * scripts/e2e-stack.mjs), which hold a stand-in mailbox and no key to spend, and
   * by nothing else; compared to the literal 'true' as `EMBEDDINGS_STAND_IN` is.
   */
  DRAFT_STAND_IN?: string;
  /**
   * Writes the same description for any rewrite asked of Claude, rather than asking a model (`src/ai/rewrite-stand-in.ts`, "Item
   * form: a description can't be rewritten once words were added at its end…", issue 2160). Set by the two local stacks and by
   * nothing else; compared to the literal 'true' as `DRAFT_STAND_IN` is.
   */
  REWRITE_STAND_IN?: string;
  /**
   * Reads a capture's screenshot with one recorded answer rather than asking a model (`src/ai/chat-stand-in.ts`, "Capture: a
   * captured chat screenshot is never seen by the reading", issue 2149), for a capture of images alone and for no other.
   * Set by the browser tier's stack (scripts/e2e-stack.mjs) and by nothing else, because that stack has no model key on
   * purpose; compared to the literal 'true' as `EMBEDDINGS_STAND_IN` is.
   */
  CLEAN_UP_STAND_IN?: string;
  /** The application Google knows this Cockpit as, and the secret that proves it. */
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /**
   * The application Microsoft knows this Cockpit as, and the secret that
   * proves it, for connecting a Workspace's Teams account ("Connect a
   * Microsoft Teams source account", issue 485).
   *
   * Both optional in the type, unlike Google's above, and the difference is
   * what each one's absence means: without Google's, nobody can sign in at
   * all, while without these a deployment simply connects nothing and works
   * in every other way - the same standing `BACKUP_TOKEN` below has. The
   * connect route refuses where either is missing rather than sending
   * somebody to Microsoft to be turned away there.
   *
   * Both are secrets set per environment (`wrangler secret put`,
   * docs/deployment.md, "Secrets and access"), the client id included: no
   * Entra registration exists yet, so a placeholder in wrangler.jsonc would
   * be configuration nobody chose.
   */
  MS_CLIENT_ID?: string;
  MS_CLIENT_SECRET?: string;
  /**
   * The Azure Bot resource's own Microsoft App ID, which is the audience of
   * every call the Bot Framework signs for this Cockpit ("Save a Teams message
   * to Cockpit", issue 486).
   *
   * Optional for the reason the pair above is, and its absence is what makes
   * the Teams ingress not exist at all rather than exist and refuse everything
   * (`connectors/registry.ts`): a deployment with no bot behind it answers 404
   * at that address and works in every other way.
   *
   * **Separate from `MS_CLIENT_ID`, even where an operator registers both
   * against the same Entra application.** They are the audiences of two
   * different tokens - one an identity a person signs in with, the other a
   * channel's own call - and a single value would make widening one of them
   * silently widen the other.
   */
  MS_BOT_APP_ID?: string;
  /**
   * The Google OAuth client a Workspace connects a Gmail account through
   * ("Connect a Gmail account to a workspace, and disconnect it", issue 724),
   * and its secret.
   *
   * **Its own client, never `GOOGLE_CLIENT_ID`'s**: this one asks for the
   * permission to change mail and is published unverified, so Google warns on
   * it and caps it at 100 users; the sign-in client asks for neither and must
   * stay clear of both. Optional for the reason the Microsoft pair is: an
   * environment without them does not register Gmail (`connectors/registry.ts`),
   * so offers no way to connect it, and works in every other way. Both are
   * secrets per environment (docs/deployment.md, "A Google Cloud project for
   * Gmail").
   */
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  /**
   * Where Gmail's API is reached, in place of `https://gmail.googleapis.com`.
   * Unset everywhere but local development and the browser suite, which point
   * it at the stub issuer's stand-in mailbox (scripts/lib/stub-issuer.mjs), so
   * bringing in labelled conversations can be driven without a real mailbox
   * ("Bring in the conversations already labelled Cockpit as tasks", issue
   * 725). Absent from every environment block for the reason
   * `BOT_FRAMEWORK_METADATA_URL` below is: a deployment that set it would
   * send its access tokens wherever it pointed. **Believed only where it names
   * a local host** (`standIn`, connectors/registry.ts), so one set by mistake
   * is ignored; `OIDC_ISSUER` is read the same way for Gmail.
   */
  GMAIL_API_ORIGIN?: string;
  /**
   * Where Microsoft Graph is reached, in place of `https://graph.microsoft.com`,
   * for Outlook ("Connect Outlook from Settings, wherever the Microsoft client
   * is set", issue 1048). Read exactly as `GMAIL_API_ORIGIN` is: set only by
   * local development and the browser suite, at the stub issuer's stand-in
   * mailbox, and believed only where it names a local host (`standIn`).
   */
  GRAPH_API_ORIGIN?: string;
  /**
   * What the Twilio connector needs to text a code to a phone and to check a text it is sent
   * ("Connect a phone in Settings by confirming a code texted to it", issue
   * 1335; "Text the Cockpit number and the note lands in the Inbox", issue 1336): the account, its auth token
   * (which also checks the signature of a text), the Verify service the codes go
   * through, and the Cockpit number a connected phone texts.
   *
   * All four optional, and the connector is registered only where all four are
   * set (`connectors/registry.ts`): production alone, so staging and local offer
   * no way to connect a phone, and an environment without them has no `/ingress/twilio/`
   * address either. The first three are secrets; the number is not, and is
   * put in the secret store beside them for want of one bought yet, as
   * `MS_CLIENT_ID` is (docs/deployment.md, "Twilio").
   */
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_VERIFY_SERVICE_SID?: string;
  TWILIO_NUMBER?: string;
  /**
   * The subdomain this environment receives Email to Cockpit mail on, such as
   * `in.example.com` ("Get an Email to Cockpit address, and receive mail at
   * it", issue 1466): Email Routing's catch-all there sends every mail to this
   * Worker (docs/deployment.md, "Email to Cockpit"). **Not a secret.** Unset,
   * the environment receives no mail: Settings draws no *Your account* panel,
   * and every mail that reaches it anyway is rejected.
   */
  EMAIL_DOMAIN?: string;
  /**
   * `'true'` makes the email event throw after logging a mail to a held
   * address - set by hand on staging for the spike alone, to see what Email
   * Routing does with a mail whose event threw, then taken off again
   * (docs/deployment.md, "Email to Cockpit"). Compared to the literal, as
   * `GUEST_SIGN_IN` below is.
   */
  EMAIL_EVENT_THROWS?: string;
  /**
   * Where Twilio Verify is reached, in place of `https://verify.twilio.com`.
   * Unset everywhere but local development and the browser suite, which point
   * it at the stub issuer's stand-in (scripts/lib/stub-issuer.mjs), since no
   * text reaches a phone from a laptop; the stand-in accepts one fixed code.
   * **Believed only where it names a local host** (`standIn`,
   * connectors/registry.ts), for the reason `GMAIL_API_ORIGIN` is.
   */
  TWILIO_VERIFY_ORIGIN?: string;
  /**
   * What a connected source account's credential is sealed with: 32 random
   * bytes, base64 (`src/connectors/credential-crypto.ts`).
   *
   * Optional for the reason the two above are, and refused rather than worked
   * around: an environment with no key stores no credential at all, because
   * the alternative - storing one in the clear - is the thing this exists to
   * make impossible. **Losing it makes every stored credential unreadable**,
   * which is a disconnect-and-connect-again for whoever holds one rather
   * than lost work, and docs/deployment.md says so where it says how to make
   * one.
   */
  CONNECTOR_CREDENTIAL_KEY?: string;
  /**
   * Where this environment is reached by the people using it, which is where a
   * sign-in comes back to. Not this Worker's own address: in development the
   * browser is on Vite, which proxies only the Worker's own prefixes here.
   */
  APP_ORIGIN: string;
  /**
   * Who to believe about who somebody is. Unset everywhere but local
   * development and the browser suite, which point it at the stub issuer so
   * they run the same flow a deployment runs (src/auth/issuer.ts) - for
   * signing in, connecting Teams and connecting Gmail alike.
   */
  OIDC_ISSUER?: string;
  /**
   * Where the keys a pushed Teams message is checked against are published.
   * Unset everywhere but local development, which points it at the same stub
   * the sign-in flow uses (scripts/lib/stub-issuer.mjs) - so the one path
   * nobody can drive on a laptop, Teams having no local anything, is drivable
   * ("Save a Teams message to Cockpit", issue 486).
   *
   * **A deployment that set this would believe whoever it pointed at**, which
   * is exactly the standing `OIDC_ISSUER` above already has and is why both
   * are absent from every environment block.
   */
  BOT_FRAMEWORK_METADATA_URL?: string;
  /**
   * Whether this environment offers a way in without a Google account at all
   * ("Sign in as a guest, without a password", issue 354). Set on production,
   * and on the two local stacks so the control can be driven at all;
   * deliberately absent from staging, which holds real rows rather than being
   * somewhere to show a stranger the product.
   *
   * Optional in the type because absence is how it is turned off, so an
   * environment that has never set it must compile and refuse the route rather
   * than fail to build.
   *
   * **Compared to the literal `'true'`, not merely truthy.** Every var here is
   * a string, so a stray `"false"` typed into an environment block meaning to
   * turn this off would otherwise turn it on - the one value that ever came
   * from a person's own judgement rather than from a boolean.
   */
  GUEST_SIGN_IN?: string;
  /**
   * Where Cloudflare Web Analytics shows this Cockpit's page traffic, which the
   * admin's Usage window links to and never fetches ("Add an admin Usage window
   * for sign-ins and guest sessions", issue 654). Enabling Web Analytics in the
   * dashboard and setting this are both a person's steps.
   *
   * Optional: absent or empty means no link is shown. Only an http(s) address
   * is used (`accounts/usage.ts`).
   */
  WEB_ANALYTICS_URL?: string;
  /**
   * The operator's secret, and the only thing standing in front of the backup
   * routes. Optional in the type because it is a secret rather than a binding:
   * an environment that has not had one put in it must refuse those routes
   * outright rather than fail to compile, since every *other* route has to go
   * on working (`src/auth/operator.ts`).
   *
   * Set per environment, both of them, because secrets are not inheritable:
   * `wrangler secret put BACKUP_TOKEN` and again with `--env staging`.
   */
  BACKUP_TOKEN?: string;
  /**
   * What Cockpit talks to Claude with, and the application's own credential
   * rather than anybody's - so it has no settings screen ("Clean up a captured
   * note into a clear title and a fuller message", issue 296).
   *
   * Optional in the type for the reason `BACKUP_TOKEN` is: it is a secret
   * rather than a binding, and an environment that has not had one put in it
   * has to go on working with nothing enriched rather than fail to compile.
   * `/health` reports whether it is set, because that is the difference between
   * "nothing is being enriched" and "nothing is wrong".
   */
  ANTHROPIC_API_KEY?: string;
  /**
   * Which Anthropic workspace the key belongs to, sent as `anthropic-workspace-id`.
   *
   * Needed when the key is scoped to the organisation rather than to one
   * workspace, which answers `400 invalid_request_error` without it - a failure
   * that reads like a broken integration rather than a credential's scope. Set
   * beside the key and by the same command, because it is part of the
   * credential and means nothing without it; unset is correct for a
   * workspace-scoped key, so the header is only sent when there is one.
   */
  ANTHROPIC_WORKSPACE_ID?: string;
  /**
   * Which system this deployment is, named by its own configuration
   * (`wrangler.jsonc`): `production` or `staging`. **A Worker with none is
   * local**, and anything else reads as local too (`gateway/environment.ts`),
   * so an unconfigured Worker never writes a row as production's. Decides
   * whether a Claude call is recorded here or sent to production.
   */
  ENVIRONMENT?: string | undefined;
  /**
   * The branch the local checkout is on, handed to the Worker by `pnpm dev`
   * (`scripts/dev.mjs`) and carried on every record a local Worker sends.
   */
  CHECKOUT_BRANCH?: string | undefined;
  /**
   * What an environment other than production sends its records to
   * production under, and so the one thing that lets it spend its Claude key:
   * without it a key counts as no key (`gateway/environment.ts`). A secret
   * (`wrangler secret put USAGE_RECORDING_TOKEN --env staging`, or `.dev.vars`
   * locally), holding the same value production holds as its own
   * `USAGE_TOKEN_STAGING` or `USAGE_TOKEN_LOCAL`. Unused in production, which
   * writes its own rows.
   */
  USAGE_RECORDING_TOKEN?: string | undefined;
  /**
   * Production's address, where those records go; the route is
   * `gateway/receive.ts`'s. Configuration rather than a secret: set in
   * `wrangler.jsonc` for staging and by `pnpm dev` for a local Worker.
   */
  USAGE_RECORDING_URL?: string | undefined;
  /**
   * A service binding to production's Worker, declared in staging's block
   * alone (`wrangler.jsonc`), which is how staging's records reach it:
   * Cloudflare refuses a same-account fetch of production's `workers.dev`
   * address, so `gateway/send.ts` sends through this where it exists and over
   * HTTPS to `USAGE_RECORDING_URL` where it does not ("Send staging's usage
   * records to production through a service binding, since its workers.dev
   * address refuses them", issue 1618). Absent in production, locally and in CI.
   * Typed as the one method used rather than as `Fetcher`, whose platform types
   * clash with the web app's, which type-checks this file too.
   */
  PRODUCTION?: { fetch(input: string, init?: RequestInit): Promise<Response> } | undefined;
  /**
   * **Production's three recording tokens, one per environment that sends**,
   * each a separate secret so one leaked is revoked alone. Which one a request
   * carries is the only thing that says which environment its records are
   * (`gateway/receive.ts`). Optional in the type for the reason `BACKUP_TOKEN`
   * is: an environment holding none refuses every record sent to it. Set in
   * production only (`wrangler secret put USAGE_TOKEN_STAGING`), and distinct
   * from each other and from `BACKUP_TOKEN`.
   */
  USAGE_TOKEN_STAGING?: string;
  USAGE_TOKEN_CI?: string;
  USAGE_TOKEN_LOCAL?: string;
  /**
   * **What the Harness Monitor reads Cockpit's Claude calls under**, and the
   * only thing that opens `GET /v1/usage-records` ("Let the Harness Monitor
   * read Cockpit's Claude calls, without users, under a token of its own",
   * issue 1481). It opens that and nothing else, and no other token opens it.
   * Optional in the type for the reason `BACKUP_TOKEN` is: an environment
   * holding none refuses every read. Set in production
   * (`wrangler secret put USAGE_READ_TOKEN`) and in the Harness Monitor under
   * the same name; distinct from every token above.
   */
  USAGE_READ_TOKEN?: string;
  /**
   * How many seconds a settle- or correction-triggered refresh waits for a
   * later one to take its place (`src/accounts/debounce.ts`). Unset everywhere
   * but the backend suite, which sets `0` so a case going through the real
   * queue does not wait out a window it is not asserting on.
   */
  REPROPOSE_DEBOUNCE_SECONDS?: string;
  /**
   * Connectors registered beside the registry's own list
   * (`connectors/registry.ts`). Set by nothing in any deployment, nor in
   * `pnpm dev`: the backend suite puts fake connectors here, so a rule of the
   * generic host is proved against a source it scripts rather than against
   * Gmail's own behaviour ("Check a pulled connector on its cadence through
   * the generic host", issue 891). An object rather than a var, so only code
   * running beside the Worker can set it.
   */
  TEST_CONNECTORS?: readonly Connector[];
}
