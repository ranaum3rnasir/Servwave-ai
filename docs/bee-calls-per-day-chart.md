# Calls per Day Chart

The **Calls per day** chart on the Bee Home tab ([CallsPerDayChart.tsx](../frontend/src/pages/v2/bee/components/CallsPerDayChart.tsx)) visualizes daily call volume across the selected date range (e.g., **Last 30 days**), broken down by call outcome. Every day in the range is shown, including days with zero calls.

---

## View Modes: Grouped vs. All Outcomes

Use the **Grouped | All outcomes** toggle in the top-right header to switch how each daily bar is segmented:

- **Grouped** (default): Stacks calls into **4 high-level outcome groups** (`Converted`, `Needs follow-up`, `Not a fit`, `No contact`), one color per group. Best for spotting overall conversion and contact trends at a glance.
- **All outcomes**: Expands each group into its **10 individual outcome tags**, using darker/lighter shades of the parent group's color. Best for seeing specific reasons (e.g., *Warranty plan* vs. *New Job*, or *Wrong number* vs. *Do not call*).

---

## Outcome Groups & Stack Order

Bars are stacked **bottom → top** in the following order (most positive/actionable at the bottom, no-contact outcomes at the top):

| Stack Position | Group | Group Color | Individual Tags (All outcomes mode) |
| :--- | :--- | :--- | :--- |
| 1 (Bottom) | **Converted** | `#257de0` (Blue) | **Warranty plan** (`#1b64be`), **New Job** (`#6aabf1`) |
| 2 | **Needs follow-up** | `#f47230` (Orange) | **Needs a human** (`#d45a1c`), **Callback later** (`#f8a274`) |
| 3 | **Not a fit** | `#6a4ce2` (Purple) | **Has other coverage** (`#4f35b8`), **Not interested** (`#7d63ea`), **Wrong number** (`#a493f1`), **Do not call** (`#2e1f7a`) |
| 4 (Top) | **No contact** | `#c3c9d4` (Slate) | **No answer / Machine** (`#c3c9d4`), **Other** (`#9aa3b2`) |

---

## Chart Elements

- **Stacked bars:** Each segment's height equals the number of calls with that outcome (or group) on that day. Only the top visible segment of each bar has rounded top corners.
- **Y-axis:** Integer call counts in steps of `2`.
- **X-axis:** Short calendar dates (e.g., `Dec 3`), evenly spaced across the selected range.
- **Daily average line (`avg X.X`):** A horizontal dashed reference line showing the average calls per day across visible groups in the selected date range.
- **Date range selector:** Changes the window (e.g., Last 7 days, Last 30 days) and updates the subtitle (`Outcomes by day · ...`).

---

## Legend Chips (Filtering Groups)

Above the chart, each of the 4 groups has a pill chip showing its **color dot**, **name**, and **total call count** for the selected range (e.g., `Converted 27`).

- Click a chip to **hide or show** that group in the chart, average line, and hover panel.
- Hidden chips appear with a **dashed border** and **hollow dot**.
- At least **one group** must remain visible at all times.

---

## Hover / Click Panel & Call Logs Drill-Down

- **Hover** over any day column to highlight that day (other bars fade to 35% opacity) and open a floating breakdown panel beside the bar.
- **Click** a day column to **pin** the panel open (useful on touch devices or when inspecting numbers). Press `Esc` or click outside the chart to close it.
- **Panel contents:**
  - **Header (`View all →`):** Shows the date and total calls for that day.
  - **Breakdown rows:** Lists each non-zero group (top-to-bottom matching the bar stack) and its individual non-zero tags underneath. Zero-call days display `No calls this day`.
- **Click-through to Call Logs:** The header, every group row, and every tag row are links that open the **Call Log** tab pre-filtered to that exact **date** and **outcome(s)** (Cmd/Ctrl+click opens in a new tab).
