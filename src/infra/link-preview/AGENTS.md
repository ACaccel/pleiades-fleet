# Link previews and social media

[Providers](providers/), [gallery sources](gallery/), the renderer
[`social-preview.ts`](../discord/social-preview.ts) and [feed platforms](../social-feed/);
settings schemas are linked from [configuration](../../../docs/configuration.md#feature-blocks).

## Media rules

- Keep provider metadata retrieval separate from Discord rendering and delivery;
  providers return a neutral post model with every media item in post order.
- Render custom cards (X, Facebook, Threads, Bahamut) as Components V2 containers
  with all post metadata above the media: containers render about twice as wide as
  embeds, and an embed with attachments lets Discord put the video above it.
- Every request goes through the shared [HTTP client](../http/client.ts) with the
  address-guard dispatcher (`createPublicDispatcher`: bounded DNS, private addresses
  refused on every hop) and an `onRedirect` host check; downloads add size caps,
  deadlines and concurrency limits.
  Only `*.hath.network` image hosts may use a non-default (unprivileged) port.
- When media cannot be delivered, keep the card and add a clickable fallback link.
- Facebook and Threads cards use validated OpenGraph metadata from the proxies
  instead of relying on Discord to expand a proxy URL.
- Pixiv reuses the rewrite strategy with normalized artwork paths; its proxy-host
  list gates both registry loading and guild settings capabilities, so a deployment
  without it never advertises Pixiv.
- Gallery providers (nhentai, wnacg, E-Hentai) act only in age-restricted channels
  and skip before any request elsewhere. E-Hentai reads stay behind a two-request
  concurrency limit to avoid rate bans.

## Feeds

- Feeds are configured independently of previews; X feeds reuse the same renderer.
- Ordered-cursor sources (X, Bahamut) never skip unseen records: a page-limit gap is
  an error. Snapshot sources (YouTube) keep a bounded seen-ID ledger.
- One keyword parser ([`keyword-expression.ts`](../social-feed/keyword-expression.ts))
  serves editor validation and matching; no other content recognition.

## Tests

Test download rejection and send failures with fixtures, never live upstream requests.
