# Poker Logger

One player's record of live poker results: what was played, what was won or lost, and how much poker money is on hand.

## Language

**Session**:
One continuous sitting of live poker, with a date, a duration and a **Result**. Two sittings on the same date are two Sessions.

**Result**:
The net amount won or lost in one **Session**: cash-out minus everything bought in.

**Profit**:
The sum of **Results** over a set of **Sessions**. Moving money in or out of the **Bankroll** never changes it.

**Bankroll**:
The money set aside for live poker: all-time **Profit** plus the net of all **Transfers**.

**Transfer**:
Money moved into or out of the **Bankroll** for a reason other than playing; positive when it goes in, negative when it comes out.

**Hourly Rate**:
**Profit** divided by hours played, over the same set of **Sessions**.

**Period**:
The inclusive range of dates the figures cover: all time, or from one date to another. The **Bankroll** and the **Last-1,000-Hours Rate** are all-time whatever the Period.

**BB/hour**:
The **Hourly Rate** in big blinds at a $3 big blind, whatever was really played, rounded down to 0.1.

**Winning Percentage**:
The share of **Sessions** with a **Result** above zero. A Session that broke even is not a win.

**Last-1,000-Hours Rate**:
The **Hourly Rate** over the latest **Sessions** that add up to 1,000 hours or, where one straddles that line, just over. It exists only once more than 1,000 hours are played.

**Entry**:
A **Session** or a **Transfer**, where it doesn't matter which: what the player adds or edits.

**Unsaved Entry**:
An added **Session** or **Transfer** kept on the phone because the sheet isn't known to hold it. It is in no figure or list, and is sent again only when the player says so. A correction of a row is never one.

**Try**:
One attempt to save an **Entry**, from the moment it is sent until it is known to be in the sheet or the player has seen to it. An added one's is the **Unsaved Entry**; a correction's is only word of it.

**In doubt**:
Of a **Try**: it may be in the sheet though no answer says so. The player reads "It may have been saved". It ends when its **Marker** is found, so it was saved, or is still missing once the **Try** can no longer reach the sheet, so it was not.

**Marker**:
An invisible note that a **Try** leaves in the sheet together with its row, different for every **Try**. The sheet takes each one only once, so a **Try** that arrives twice is saved once.

**Matching Row**:
A row that already holds exactly the values about to be added: the same date, hours and **Result** for a **Session**, or the same date and amount for a **Transfer**.

**Unreadable Row**:
A row of the player's sheet that holds something but not a whole **Session** or **Transfer**, such as one with no hours. It is named to the player and left out of every figure. A blank row is not one.

**EWMA**:
The smoothed **Hourly Rate**: a running average over all **Sessions** in date order that weighs recent hours more.

**Smoothing Rate**:
How strongly the **EWMA** follows recent hours: a number between 0 and 1 that the player keeps in the sheet.
