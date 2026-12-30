# Design of v0.1

The five main decisions are under "Design" in [plan.md](plan.md). This page describes the build and
the smaller decisions, each with its reason.

## Parts

| File | Does |
| --- | --- |
| `server/adapter.ts` | Everything that uses Paseo's access interface. The one file to change when that interface changes |
| `server/service.ts` | Links, renewal, removal, and what the admission hook answers |
| `server/signins.ts` | When a sign-in holds, renewal tickets, which device redeemed a link |
| `server/web.ts` | The sign-in pages and their checks |
| `server/oidc.ts` | What is asked of `openid-client`; no token checks of its own |
| `server/state.ts` | State on disk: private, atomic, bounded |
| `client/` | The settings screen |

The protocol is done by [`openid-client`](https://github.com/panva/openid-client) (certified) and
[`jose`](https://github.com/panva/jose). ID token signatures are verified against the provider's
keys, not only trusted because TLS delivered the token. Each callback reads the provider's metadata
anew, so changed keys work at once.

## A sign-in belongs to exactly one device

Paseo does not say which invitation a device redeemed: the admission hook knows the device, the
invitation events know the invitation, and nothing names both (0.23.0). The strictest safe rule:

- Devices of a plugin-managed account come only from the sign-in page. Hand-made invitations for
  such an account are refused, both when created and when redeemed.
- A new link revokes every unused link of that person, so at most one can be redeemed.
- When the link is issued, the account's devices are noted. After the redemption, the sign-in goes
  to the one device that is new; or, if none is new, to the only known one used since the link was
  issued. If that is not unambiguous, nobody gets it and the device signs in again.
- One change at a time per person.

The cost: two links of one person cannot be open at once.

## Smaller decisions

| Decision | Reason |
| --- | --- |
| Until the setup is complete and access control is on, the start page offers no sign-in | A button that can only end in a refusal helps nobody. Visitors get one page for every reason; the reason is in the settings, for owners |
| Links are issued only while access mode is `protected` | A plugin cannot see whether a host password is set, so it cannot accept "open with password" as the plan allows |
| An `error=` answer from the provider removes nothing | It is not authenticated: anyone holding a renewal address could produce it and sign somebody out |
| A missing groups claim counts as no group | Failing closed |
| Microsoft's shared issuers are refused | For them `openid-client` accepts whichever tenant the token names, and group names do not say whose they are |
| A subject Paseo would alter is refused, not hashed | Paseo trims it and stores UTF-8, so two subjects could name one account. Hashing would hide the person from the owner and change every existing account |
| Groups, claim name and issuer apply at once | Each sign-in records the mapped groups, claim, issuer and the rights the account was given; all sign-ins of one account carry the newest. A sign-in holds only while the account carries exactly what the settings give now, so an account that cannot be updated is refused |
| A settings change deletes no device | An owner's mistake has to be reversible. A sign-in that finds no mapped group deletes devices only when the provider no longer lists the groups recorded for the person |
| An account left without a mapping is given `daemon.read` | Paseo wants at least one permission. A device let in while the plugin is off then holds no more than that |
| Unreadable settings refuse every sign-in and change no account | Without them nothing says what is due |
| Taken out of every group: all devices go at the next sign-in attempt | Nothing tells the plugin earlier without stored refresh tokens, which v0.1 does not keep |
| Every start closes the connections of all accounts the plugin made: at once, and again when its hooks are live | While a plugin is stopped or replaced, Paseo admits devices without an end and judges only new connections. Hooks go live after the entry has returned and nothing announces it, so the plugin asks for an invitation no host can make and waits to be asked about it (`whenLive`) |
| Before other rights are sent to Paseo, the state records none | Paseo may take them and the answer or the state file then fail. The record would still show the old rights, and too high ones would never be corrected. `[]` means not known: refused until a later start, settings change or sign-in writes them. If it cannot be recorded, nothing is sent |
| A failure for one account does not stop the others | Closing and listing are tried again a few times, and the second round at start always runs |
| Signing out removes the device first, then the unused links | Nothing that fails afterwards may leave the device signed in |
| A sign-out dated in the future does not count | It is left over from before the clock was set back, and would block new sign-ins until then |
| Closing connections costs push registrations, and this is accepted | `sessions.evict` for an account also makes Paseo forget its phones until the app connects again (read from the 0.23.0 code, not tested). Without closing, open connections would keep their old rights |
| A shorter lifetime applies at once, a longer one to later sign-ins only | Never extend what was already granted. Paseo keeps the end an open connection was admitted with, so shortening closes the connections and the apps reconnect |
| A sign-out or removal is remembered per person for an hour, on disk | An unused link, an open confirmation page or a sign-in under way must not restore what was just taken away, also after a reload |
| One renewal ticket per device, 24 hours | Retries of an expired device must not pile up, and the button must keep working for a while |
| The ticket is in the address | The app's button can only open an address. It grants nothing without signing in as the device's own account |
| The sign-in pages follow the browser unless the owner chose a language; a chosen one wins | A host set to German should not greet in English because a browser prefers it. The admission hook is not told the app's language, so the refusal message in the app is English when left to automatic. The settings screen also follows the app's language |
| German settings labels follow that setting too | The 0.23.0 app has no German |
| Over HTTPS the cookies are `__Host-` cookies for `/` | A neighbouring host name can plant any other cookie and have somebody finish its sign-in. Paseo on the same host name receives them too; they are sealed, `HttpOnly` and short-lived |
| Only the page with the one-time link has a script, allowed by its hash | Copying needs one. It reads the link from the page, stores and loads nothing, and the page works without it |
| The button to Paseo appears only if the daemon address answers with Paseo's web app | A host without `features.webUi` would give a dead button. The plugin asks from the host, so an address it cannot reach from there gets no button either |
| People paste the link into Paseo themselves | The 0.23 web app opens `#offer=` links (relay) from its address, but not direct `tcp://…?invite=` ones. The plugin does not work around that by writing into the app's storage |
| `Referrer-Policy: same-origin` | With `no-referrer` browsers send `Origin: null`, and the confirmation form checks the origin |
| Plain `http` only for loopback, for both the public address and the issuer | Cookies and codes must not travel unprotected |
| Apps may be given a dial address without TLS, with a warning | Private networks with their own encryption exist |
| The secret file must be closed to group and others | So `0444` container secrets are refused |
| Rate limit: 40 requests per caller and minute, 600 in total, no separate share for sign-ins under way | A sign-in takes about four. That a few addresses can use up the total is a documented limit |
| The settings warn about forwarding headers from an address that is not a trusted proxy | Without the setting everybody behind the proxy is one caller |

## Limits of what is kept

In memory: rate-limit entries (10 000), one lock and one binding per person being signed in. On
disk: sign-ins (5000, dropped 30 days after they ended), pending links (500), tickets and used
one-time values (5000 each, dropped when they end).

## Accepted gaps

- If Paseo fails to list the accounts four times in a row (about 21 seconds), a settings change or a start closes nobody's connections. New connections are judged correctly; the log names the failure.
- If the clock is set back right after a sign-out, that sign-out no longer counts, and a confirmation page still open from before works until it expires. Otherwise a wrong clock could lock a person out.
- A known device could take over a sign-in if the newly enrolled one is removed between redeeming and matching while exactly one older device of the same person retries; Paseo would have to name the redeemer to rule it out.
- Every callback with a valid flow cookie and an invented code causes a metadata and a token request at the provider; only the request limit bounds this.
