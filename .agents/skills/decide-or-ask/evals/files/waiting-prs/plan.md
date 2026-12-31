# Plan (docs/plan.md on main)

- [x] 1–7 …
- [ ] 8. **Attendance export.** A teacher downloads a course's attendance as CSV from the course page's existing "Download" menu. Columns: student name, email, lessons watched, last visit. New route `GET /courses/:id/attendance.csv` in `apps/api`, teachers of that course only. Independent of the open fixes.
- [ ] 9. **Caption size.** A setting in the player's existing settings menu: small, medium (default), large. Builds on the full-screen captions fix (#32).
- [ ] 10. **Course search.**
