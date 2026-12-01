# Roadmap: get the remix working on its own database

## Agentic Marketing backend setup
- [x] Apply missing schema and verify four tables, RLS, policies and grants; preserve the existing event-category constraint.
- [x] Deploy current agentic-marketing, journey-actions and process-journeys and verify live responses without running a sweep.
- [x] Mirror eligible Communication Center permissions exactly and verify three saved rows and tab visibility with a temporary test administrator; remove temporary access afterward.

## Meta Ads Connector
- [x] Add connector-only subsection after Calendar with named new campaigns and website destinations.
- [x] Implement authorized uploads, paused creation, explicit activation and campaign status.
- [x] Verify connected account, Instagram identity and desktop/mobile form with draft recovery; no live ad creation or activation tested.
- [x] Open connector campaigns inside the app with live campaign, ad set, ad and 30-day performance details.

- [ ] 1. Get a structure-only export of the "Application test - Stage" database (waiting on the user)
- [ ] 2. Clean the export for this project
- [ ] 3. Load it into this project's Lovable Cloud database
- [ ] 4. Import starting data from CSV files (optional, waiting on the user)
- [ ] 5. Link abhishek.kvp2979@gmail.com to a top-level admin profile
- [ ] 6. Re-enter the 29 secrets and link Zoho Books (waiting on the user)
- [ ] 7. Verify: preview builds, admin sign-in works, check the main pages
