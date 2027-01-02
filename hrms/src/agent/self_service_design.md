---
name: Norbital HRMS — Employee Self-Service
description: Native Norbital interface for employee self-service.
---

# Design System: Norbital HRMS

## Overview

**Creative North Star: "Native Norbital"**

The employee self-service interface, on native data. This app inherits the realm design system (the realm root's `.agent/DESIGN.md`), implemented by the installed `@norbital-ai/ui` package. This document records the local application of that system; it does not define another palette, font scale, or component theme.

**Key Characteristics:**

- Compact operational density and quiet hierarchy.
- Native shell, profile form and face enrolment sheet.
- Equal hierarchy in light and dark themes; explicit loading, error, and empty states.

## Colors

Inherit the realm's warm cream light theme, midnight dark theme, neutral interaction colors, and restrained orange action accent. Use the installed semantic background, foreground, card, border, input, muted, primary, ring, and destructive tokens. Theme values remain owned by the realm and UI package, not copied here.

**The Native Inheritance Rule.** Use shared semantic tokens and native variants; do not create a local visual theme.

## Typography

Use native Geist Sans; reserve Geist Mono for appropriate technical data. Keep the package's complete heading and label recipes. Product text uses the existing compact UI band, with muted metadata beneath primary information. Header identity uses normal native emphasis. Do not restyle shared sheet titles or field labels at call sites.

## Layout and access

Open the linked profile directly, including from an annual reminder. Use the native AppShell with the
member name and face action. Keep confirmation in the record's footer: a button until the member
confirms this year, then the day they did. Save edits before confirming. Only the signed-in member
may confirm for today.

Use a bounded RecordShell and the native Form, Grid and Field controls for contact, identification,
bank, tax statement and document details. Keep the single form usable at narrow widths. Show an explicit loading,
error or unlinked state. Use a Sheet for face enrolment and disable it during suspension.

The page queries only the linked profile and the person's own tax statements. Leave requests, pay information, employment terms,
other people and work calendars are outside employee access.
