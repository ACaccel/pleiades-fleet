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
  deadlines and concurrency limits. Only `*.hath.network` image hosts may use a
  non-default port, and only an unprivileged one.
- When media cannot be delivered, keep the card and add a clickable fallback link.
- A rewrite provider sets `expectsVideo` only where the link itself proves a video
  (an Instagram reel); such a preview posted without video is probed again three times.
- Pixiv is neither loaded nor advertised in guild settings while its proxy-host list
  is empty.
- A post X marks as sensitive (read from `twitterApiBaseUrls`) stays a proxy link flagged
  `sensitive`, spoilered outside age-restricted channels; unmarked posts show as they are.
- Gallery providers (nhentai, wnacg, E-Hentai) act only in age-restricted channels
  and make no request elsewhere; E-Hentai reads keep their concurrency limit to avoid
  rate bans.

## Feeds

- Feeds are configured independently of previews; X feeds reuse the same renderer.
- Ordered-cursor sources (X, Bahamut) never skip unseen records: a page-limit gap is
  an error. Snapshot sources (YouTube) keep a bounded seen-ID ledger.
- One keyword parser ([`keyword-expression.ts`](../social-feed/keyword-expression.ts))
  serves editor validation and matching; no other content recognition.

## Tests

Test download rejection and send failures with fixtures, never live upstream requests.
