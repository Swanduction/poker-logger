# The app has no server: the page talks to Google itself

The app has to work wherever the phone has signal, with the player's PC off. It is a set of plain files on GitHub Pages; the page signs in to Google as the player, reads and writes the sheet directly, and does everything a server did. Decided in #17.

## Considered Options

- **A server on the player's PC, reached through Tailscale**: we did this, and dropped it, because the app was gone whenever the PC was off, and the service, the startup task and Tailscale all needed looking after. It kept the key to the sheet off the phone and never asked for a sign-in.
- **A small hosted server**: keeps saves in order in one place and signs in about once a month, but a hosting company would hold a key that can change the sheet. It is the fallback if signing in from the installed app, or guarding against a save sent twice, proves unworkable.
- **Permission for all the player's sheets**: no need to pick a file, but far more than the app needs. It asks only for the one sheet the player picks.

## Consequences

- Google gives a page access for about an hour and renews it only on a tap, so the app opens with the last loaded figures and may need a tap for new ones.
- Nothing orders the saves of two devices, so the app is for one phone. On that phone the page keeps saves in order itself, also across a restart.
- The browser may send a save twice by itself, and no server is there to notice. A **Marker** makes the second one fail (ADR 0001).
- The repository and the published files are public, so neither may hold anything of the player's.
- Browsers let all sites at one address read each other's stored data. The app therefore has a GitHub organization of its own, from which no other site may be published.
