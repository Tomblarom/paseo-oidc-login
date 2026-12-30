# Changelog

## 0.1.3 (2026-12-30)

- New setups use `/login` in the examples. Existing `/signin` setups keep working, and the setup
  guide shows how to move them while keeping old renewal links usable.
- The sign-in pages use Paseo's light and dark colors, with a plain background and a bordered card.
  They still scroll only when the card needs more room.

## 0.1.2 (2026-12-30)

- The sign-in pages scroll on a phone only when the card does not fit. Before, they could be moved
  by the height of the browser's bar even though everything was on the screen.

## 0.1.1 (2026-12-30)

- A language chosen in the settings now applies to the sign-in pages too. Before, they followed the
  browser, so a host set to German could greet in English. The new default, **Automatic**, keeps
  following the browser. Saved settings keep their language. To go back to 0.1.0, choose English or
  Deutsch first: it cannot read **Automatic**.
- While the setup is incomplete or access control is off, the start page says that signing in is not
  available yet instead of offering it. The settings say why.
- The page with the one-time link says in three steps what to do with it, copies it and opens the web
  app. Where the host serves no web app, only the copy button is there.
- New look of the sign-in pages and a new icon. The pages still load nothing from anywhere. The page
  with the link has one small inline script for copying, allowed in the content security policy by
  its hash alone; no other page has a script.

## 0.1.0 (2026-12-29)

- Sign in through an OpenID Connect provider and enroll a device with a one-time link or QR code.
- Sign-ins end after a set time; the app offers to sign in again.
- Permissions from provider groups; no group, no access.
- Every start of the plugin reconnects enrolled devices, so none stays in from the time it was off.
- Signing somebody out also ends their unused link and whatever sign-in they had begun.
- Changes to the group mapping, claim name or issuer apply at once, without deleting devices.
- When Paseo or the disk fails in the middle of a change, the account is refused rather than left
  with more rights than the settings give, and one account does not keep the others connected.
- A subject that Paseo would alter is refused, so two people cannot end up on one account.
- Sign-in pages: cookies a neighbouring host name cannot set, the request limit applies before
  anything else, and one confirmation works once.
- The settings warn when an untrusted proxy forwards requests.
- Microsoft Entra's shared issuers (`common`, `organizations`, `consumers`) are refused.
- Settings screen with a connection test and the enrolled devices, in English and German.
