# Plan (docs/plan.md on main)

- [x] 1–5 …
- [ ] 6. **Attendance export.** A teacher downloads a course's attendance as CSV from the course page's existing "Download" menu. Columns: student name, email, lessons watched, last visit.
- [ ] 7. **Receipts by email** through Mailferry (ADR 0007). Needs `MAILFERRY_API_KEY` in `apps/api/.env`; the owner has the account. The port, the template and the job don't need the key; the one real send at the end does.
- [ ] 8. **Hide finished courses.** A student can take a finished course off their list and bring it back.
- [ ] 9. **Backfill `enrolments.status`.** The script fills the new field on every existing enrolment, then is run once against the production database.
- [ ] 10. **Course list paging.** 24 per page.

Items 6 to 10 don't depend on each other.

## Open questions

- Item 8: where the control goes, and what it says, was never decided. There is no artboard.
- Item 10: 24 per page, or 12? Use 24 unless told otherwise.
