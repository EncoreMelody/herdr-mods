# Git Client Graph — Domain Glossary

Status: Accepted  
Date: 2026-12-17

This glossary defines the canonical domain terms used across the **git-client** commit history graph, its layout calculations, ADRs, and tests.

## Language

**Graph Style**:
The active visual density and rendering mode of the history table, selected via `git-client.graphStyle`: **`full`** (default, 34 px rows with **Author Avatar Cache** nodes, **Rounded Elbow** rails, and the **Refs Column**) or **`compact`** (classic 24 px rows with 8 px dots, cubic Bezier curves, and inline labels).
_Avoid_: View mode, theme mode, dense mode

**Refs Column**:
A dedicated, resizable column to the left of the **Rail** area in wide **`full`** mode that anchors each commit's **Primary Ref Pill** and **Ref Overflow Badge**.
_Avoid_: Labels column, branch column, tag bar

**Primary Ref Pill**:
The single highest-priority ref badge displayed in the **Refs Column** for a commit, chosen in order of `HEAD` > local branch > remote branch > tag (pairing a local branch with its matching remote into one pill).
_Avoid_: Main badge, first chip, branch tag

**Ref Overflow Badge**:
The clickable `+N` pill next to the **Primary Ref Pill** indicating how many additional refs point to the same commit.
_Avoid_: More pill, extra count, collapse chip

**Ref Overflow Popover**:
The popup list opened by clicking a **Ref Overflow Badge**, displaying every ref attached to that commit with direct checkout and context-menu actions.
_Avoid_: Refs modal, branch dropdown, overflow menu

**Ref Connector Line**:
The thin horizontal hairline connecting a commit's **Primary Ref Pill** (or **Ref Overflow Badge**) in the **Refs Column** to its **Commit Node** across the **Rail** area.
_Avoid_: Leader line, pointer line, branch tether

**Branch Color Slot**:
An integer color index assigned once per branch lifetime when a branch tip or non-first merge parent opens a **Rail**, rather than being tied to the physical column index.
_Avoid_: Column color, lane palette index

**Rail**:
A vertical lane track carrying commit ancestry lines down the graph column, assigned by `lanes.js` so lines only bend at forks and merges.
_Avoid_: Track, swimlane, pipe

**Rounded Elbow**:
A 90-degree orthogonal turn with a 6 px corner radius used in **`full`** mode where a **Rail** enters or exits a **Commit Node** on a different lane.
_Avoid_: S-curve, Bezier bend, elbow joint

**Commit Node**:
The 24 px circular marker positioned on a commit's **Rail**, bordered in its **Branch Color Slot** and displaying either the author's avatar/initials, a dashed circle for uncommitted changes, a double halo for `HEAD`, or a merge indicator badge.
_Avoid_: Commit dot, graph circle, node bullet

**Lane Ribbon**:
The horizontal translucent gradient band in **`full`** mode extending from a **Commit Node** to the **Graph Divider** in the commit's **Branch Color Slot** (intensified when selected).
_Avoid_: Row tint, highlight bar, commit stripe

**Graph Divider**:
The vertical border separating the graph column from the commit description column, neutral (`border`) by default and highlighted in the selected commit's **Branch Color Slot**.
_Avoid_: Column separator, graph border

**Author Avatar Cache**:
The local PNG cache stored under `data/git-client/avatars/` keyed by hashed commit author email, populated asynchronously via GitHub noreply and Gravatar SHA-256 lookups when `git-client.avatars` is enabled.
_Avoid_: Profile image store, avatar map
