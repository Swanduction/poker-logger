# The app is hosted on the player's PC and reached through Tailscale

The app shows one person's finances and needs a server to hold the key to the sheet. It runs on the player's own PC, listens only on localhost, and is reached over HTTPS through Tailscale, whose signed-in account is the only login. Decided in #1.

## Considered Options

- **Browser only, no server**: nothing to host, but Google's browser sign-in gives short-lived access that needs a tap to renew.
- **Heroku**: always on, but it costs money and a public address needs a real login. It is the fallback if hosting on the PC proves unreliable, so settings come from the environment.

## Consequences

- When the PC is off the app can't load or save, so the phone keeps the last loaded stats and any unsaved entries.
- The server trusts Tailscale's identity header, which is safe only while it listens on localhost alone. Changing where it listens means changing the login.
