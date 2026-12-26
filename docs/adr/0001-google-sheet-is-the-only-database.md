# The Google Sheet is the only database

The player already keeps years of results in a Google Sheet, edits it by hand and wants to keep doing so. The app therefore stores nothing of its own on the server: it reads the typed values from the sheet, calculates every figure itself, and writes new rows complete with the sheet's formulas so that the sheet still works without the app. Decided in #1.

## Considered Options

- **A real database, with the sheet as an import or export**: safer writes and simpler queries, but two copies that drift, and hand edits to the sheet would stop counting.
- **Showing the sheet's own calculated columns**: no repeated formulas, but they cover only the full history in row order, so no figure could follow a chosen period.
- **An ID column to identify rows**: simpler edits and duplicate checks, but it changes the player's sheet. A row is matched by its position and the values it held when loaded instead.

## Consequences

- The definitions exist twice, in the sheet and in the app, so tests compare them.
- The app orders **Sessions** by date and the sheet's running columns follow row order, so the two can differ after a late entry.
