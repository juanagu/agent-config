# Address book

Next.js web app. `npm ci && npm run dev`, then http://localhost:3000/account/addresses with the seeded account `demo@example.test`. Backend: in-memory, three addresses.

Shipped locale: en. Targets: Google Chrome at 390 and 1280.

## Remove an address (approved design)

"Remove" on a row opens a confirmation dialog: title, the address, "Keep address" and "Remove address". Confirming removes the row and closes the dialog. Keep, Escape and a click on the backdrop close it and change nothing.
