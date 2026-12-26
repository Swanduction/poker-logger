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

**Matching Row**:
A row that already holds exactly the values about to be added: the same date, hours and **Result** for a **Session**, or the same date and amount for a **Transfer**.

**Unreadable Row**:
A row of the player's sheet that holds something but not a whole **Session** or **Transfer**, such as one with no hours. It is named to the player and left out of every figure. A blank row is not one.

**EWMA**:
The smoothed **Hourly Rate**: a running average over all **Sessions** in date order that weighs recent hours more.

**Smoothing Rate**:
How strongly the **EWMA** follows recent hours: a number between 0 and 1 that the player keeps in the sheet.
