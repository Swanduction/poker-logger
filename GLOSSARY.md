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
